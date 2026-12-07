"""Owner-local Pool requests and policy for a machine with no company relay."""

import base64
import fcntl
import hashlib
import json
import os
import platform
import pwd
import socket
import stat
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from urllib import request
from urllib.parse import unquote

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from facts import collect
from relay import NoRedirect, save, utc
from sandbox import Bookings, Podman, seconds
from sandbox_network import networks

HOST = 'personal-local'
OWNER = 'personal-owner'
ORIGIN = 'personal'
ACTIVE = {'offered', 'starting', 'running', 'ending', 'cleanup_failed'}


def home():
    uid = os.getuid()
    if platform.system() != 'Linux' or uid == 0 or uid != os.geteuid():
        raise ValueError('Personal hosts run as their Linux owner.')
    return Path(pwd.getpwuid(uid).pw_dir)


def private_directory(path):
    path.mkdir(parents=True, mode=0o700, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError('Personal Pool state must be private to the owner.')
    return path


def owner_read(path):
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd) as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
            raise ValueError('Personal Pool configuration must be controlled by the owner.')
        return json.load(file)


def allowlist(fallback=()):
    path = home() / '.local/state/banneret-pool/network-allow.json'
    try:
        return networks(owner_read(path))
    except FileNotFoundError:
        return networks(fallback)


def current_modes(runner):
    modes = runner.get('control', ['inside', 'outside'])
    return [mode for mode in modes if mode in ('inside', 'outside')
            and (mode != 'inside' or not runner.get('sign_ins'))]


def status_path(origin):
    key = hashlib.sha256(origin.encode()).hexdigest()[:16]
    return home() / '.local/state/banneret-pool' / key / 'runtime.json'


def describe(runner):
    # Personal bookings use rootless Podman, which cannot use the idmapped sign-in binds.
    return {'allowlist': allowlist(runner.get('network_allow', [])), 'signInsUnavailable': True}


def local_config():
    path = home() / '.config/banneret-pool/host.json'
    try:
        config = owner_read(path)
    except FileNotFoundError:
        return None
    runner = config['runner']
    if 'accounts' in runner or runner.get('noSeatBookings') == 'on':
        raise ValueError('A personal host uses its own Linux account.')
    modes = current_modes(runner)
    if any(not seconds(runner.get(key)) for key in ('time_limit', 'idle_limit')):
        raise ValueError('Personal Pool needs finite run and idle limits.')
    return {**config, 'origin': ORIGIN, 'runner': {**runner, 'control': modes}, 'limits': {
        **config['limits'], 'id': HOST, 'workspaces': 'off', 'showNames': 'off',
    }}


@contextmanager
def state_file(directory):
    fd = os.open(directory / 'local.lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        path = directory / 'local.json'
        try:
            state = owner_read(path)
        except FileNotFoundError:
            state = {'enabled': False, 'bookings': {}}
        yield path, state


def pool_view(config, state):
    registered = state['enabled']
    fresh = time.time() - state.get('reported', 0) < 120
    slots = config['limits']['sandbox_slots']
    policy = {'warnings': config['warnings'], 'limits': {
        'workspaceLimits': {'max': 0}, 'sandbox_slots': slots,
    }, 'control': config['runner']['control']}
    active = [row for row in state['bookings'].values() if row['view']['state'] in ACTIVE]
    hosts = [{'hostId': HOST, 'kind': 'personal', 'personalLabel': socket.gethostname(),
              'reporting': fresh, 'workspaces': 'off', 'showNames': 'off', 'policy': policy,
              'heldCount': len(active), 'waitingCount': 0, 'contention': state.get('contention')}] if registered or active else []
    return {'personal': 'on', 'hosts': hosts, 'me': {'workspaces': []},
            'bookings': [{'id': row['view']['id'], 'hostId': HOST} for row in active],
            'sandboxes': {'extension': 'never', **{key: config['runner'][key] for key in ('time_limit', 'idle_limit')},
                          'images': [{'digest': digest, 'name': name.rsplit('/', 1)[-1]}
                                     for digest, name in config['runner']['images'].items()]}}


def signed_offer(booking, body, offer_id, now):
    key = Ed25519PrivateKey.generate()
    raw = json.dumps(body, separators=(',', ':')).encode()
    sent = utc()
    header = f'relay/v1\nPOST\n/relay/v1/pool/sandboxes\n{OWNER}\n0\n{sent}\n'.encode()
    public = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return dict(id=booking, offerId=offer_id, machineId=OWNER, personId=OWNER, counter='0', sentAt=sent,
                deadline=datetime.fromtimestamp(now + 180, timezone.utc).isoformat(),
                publicKey=base64.b64encode(public).decode(), bodyBase64=base64.b64encode(raw).decode(),
                signature=base64.b64encode(key.sign(header + raw)).decode())


def booking_action(config, state, action, now):
    rows = state['bookings']
    kind = action['kind']
    if kind == 'launch':
        runner = config['runner']
        size = action['size']
        control = action.get('control', 'inside')
        if (not state['enabled'] or now - state.get('reported', 0) >= 120 or action['hostId'] != HOST
                or control not in runner['control'] or action['image'] not in runner['images']
                or size not in config['sizes']):
            raise ValueError('This personal host does not currently offer that booking.')
        if sum(row['size'] == size and row['view']['state'] in ACTIVE for row in rows.values()) >= config['limits']['sandbox_slots'].get(size, 0):
            raise ValueError('All slots for this size are in use.')
        if len(rows) >= 64:
            expired = next((key for key, row in rows.items() if row['view']['state'] == 'ended'), None)
            if expired is None:
                raise ValueError('All personal sandbox slots are in use.')
            del rows[expired]
        booking, offer = uuid.uuid4().hex, uuid.uuid4().hex
        view = dict(id=booking, state='offered', control=control, taskId=None, place=None, waitSeconds=None,
                    machineId=None, endsAt=None, reason=None)
        rows[booking] = {'size': size, 'view': view, 'offer': signed_offer(booking, action, offer, now)}
        return view
    row = rows.get(action['id'])
    if row is None:
        raise ValueError('This sandbox is no longer in Personal Pool.')
    if kind == 'cancel' and row['view']['state'] in {'offered', 'starting', 'running'}:
        row['cancel'] = True
    elif kind not in ('read', 'cancel'):
        raise ValueError('This sandbox cannot be extended.')
    return row['view']


class LocalPodman(Podman):
    def machine(self, job):
        port = self.command(job, 'port', job['container_id'], '3793/tcp')
        if not port.startswith('127.0.0.1:') or not port[10:].isdigit():
            raise RuntimeError('Sandbox port is not a loopback port.')
        try:
            opener = request.build_opener(NoRedirect, request.ProxyHandler({}))
            with opener.open(f'http://{port}/.well-known/t3/environment', timeout=2) as response:
                return json.load(response)['environmentId']
        except OSError:
            return None


def run_agent(directory, once):
    config = local_config()
    if config is None:
        raise ValueError('Create the personal host file before starting the runner.')
    boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    with (directory / 'agent.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        def report(path, event):
            booking = unquote(path.split('/')[1])
            with state_file(directory) as (file, state):
                row = state['bookings'][booking]
                if row['offer']['offerId'] != event['offerId']:
                    raise RuntimeError('Unknown local sandbox offer.')
                view = row['view']
                view.update(state=event['state'], machineId=event['machineId'], reason=event['reason'])
                if view['state'] == 'running' and not view['endsAt']:
                    until = seconds(config['runner']['time_limit'])
                    if until is not None:
                        view['endsAt'] = datetime.fromtimestamp(time.time() + until, timezone.utc).isoformat()
                save(file, state)
                return view

        runtime = Bookings(directory, config, LocalPodman(), report, boot, personal_owner=OWNER)
        history = {}
        while True:
            with state_file(directory) as (file, state):
                jobs = list(state['bookings'].values())
                facts = collect(Path('/'), config, config['warnings'], [], ([], []), history, utc())
                runtime.facts(facts, config['limits']['sandbox_slots'])
                state.update(reported=time.time(), contention=facts['contention'])
                save(file, state)
            runtime.network_allow = allowlist(config['runner'].get('network_allow', []))
            policy = {'limits': config['limits'], 'sizes': config['sizes'],
                      'control': config['runner']['control'], 'queuePolicy': {}}
            directives = []
            for row in jobs:
                offer = row['offer']
                if row.get('cancel'):
                    directives.append({'sandboxId': offer['id'], 'offerId': offer['offerId'], 'action': 'cancel'})
                if row['view']['state'] != 'offered':
                    continue
                if row.get('cancel') or datetime.fromisoformat(offer['deadline']).timestamp() <= time.time():
                    report(f'sandboxes/{offer["id"]}/state', dict(offerId=offer['offerId'], state='ended',
                           machineId=None, reason='cancelled' if row.get('cancel') else 'expired'))
                elif not facts['contention']['busy']:
                    runtime.accept(offer, row['size'], policy, [])
            for key in list(runtime.jobs):
                runtime.step(key, directives)
            if once:
                return
            time.sleep(2)


def command(action, payload, once=False):
    base = private_directory(home() / '.local/state/banneret-pool')
    directory = private_directory(base / 'personal')
    if action == 'run':
        return run_agent(directory, once)
    if action == 'network':
        if not isinstance(payload, list) or len(payload) > 64:
            raise ValueError('Enter up to 64 IP addresses or ranges.')
        save(base / 'network-allow.json', list(dict.fromkeys(networks(payload))))
    config = local_config()
    with state_file(directory) as (file, state):
        if action == 'company':
            try:
                status = owner_read(status_path(payload))
            except FileNotFoundError:
                return False
            return {**status, 'allowlist': allowlist(status['allowlist'])}
        if action in ('enable', 'booking') and config is None:
            raise ValueError('Configure the Pool runner on this machine first.')
        if action == 'enable':
            if not isinstance(payload, bool):
                raise ValueError('Choose whether to register the personal host.')
            state.update(enabled=payload, removed=not payload)
            if not payload:
                for row in state['bookings'].values():
                    row['cancel'] = True
            save(file, state)
        if action == 'booking':
            result = booking_action(config, state, payload, time.time())
            save(file, state)
            return result
        return {'configured': config is not None, 'registered': state['enabled'], 'removed': state.get('removed', False), **describe(config['runner'] if config else {}),
                'pool': pool_view(config, state) if config else None}
