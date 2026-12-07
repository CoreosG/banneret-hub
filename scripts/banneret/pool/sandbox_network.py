"""A per-booking firewall in Podman's rootless bridge namespace."""
import hashlib
import ipaddress
import json
from pathlib import Path
import re
import select
import subprocess
import sys
from contextlib import contextmanager


# Also includes the carrier-grade NAT range used for tailnet peers.
DENIED_V4 = (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
    "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16",
    "192.0.0.0/24", "198.18.0.0/15", "224.0.0.0/3",
)
DENIED_V6 = ("2001::/32", "2002::/16")


def networks(values):
    if not isinstance(values, (list, tuple)) or not all(isinstance(value, str) for value in values):
        raise ValueError("runner.network_allow must contain IP networks")
    return [str(ipaddress.ip_network(value, strict=True)) for value in values]


def bridge_name(booking):
    return "bn" + hashlib.sha256(booking.encode()).hexdigest()[:13]


def table_name(bridge):
    if not re.fullmatch(r"bn[0-9a-f]{13}", bridge):
        raise ValueError("Invalid sandbox bridge name")
    return "banneret_" + bridge


def host_routes():
    networks_found = set()
    for family in ("-4", "-6"):
        result = subprocess.run(["/usr/sbin/ip", "-j", family, "route", "show", "table", "all"],
                                check=True, capture_output=True, text=True, timeout=15)
        for route in json.loads(result.stdout):
            destination = route.get("dst", "default")
            if destination != "default":
                network = ipaddress.ip_network(destination)
                if network.prefixlen:
                    networks_found.add(str(network))
    return sorted(networks_found)


def rules(bridge, denied, allowed):
    table = table_name(bridge)
    def address_rules(values, verdict):
        result = []
        for version, family in ((4, "ip"), (6, "ip6")):
            subnets = [ipaddress.ip_network(value) for value in values]
            ranges = [str(n) for n in ipaddress.collapse_addresses(n for n in subnets if n.version == version)]
            if ranges:
                result.append(f'iifname "{bridge}" {family} daddr {{ {", ".join(ranges)} }} {verdict}')
        return result

    forward = [
        f'iifname "{bridge}" ct state established,related accept',
        *address_rules(allowed, "accept"),
        *address_rules([*DENIED_V4, *DENIED_V6, *denied], "drop"),
        f'iifname "{bridge}" ip6 daddr != 2000::/3 drop',
    ]
    incoming = [f'iifname "{bridge}" ct state established,related accept', f'iifname "{bridge}" drop']
    return (
        f"table inet {table} {{\n"
        "  chain forward {\n"
        "    type filter hook forward priority -10; policy accept;\n"
        + "\n".join(f"    {rule}" for rule in forward) +
        "\n  }\n  chain input {\n"
        "    type filter hook input priority -10; policy accept;\n"
        + "\n".join(f"    {rule}" for rule in incoming) +
        "\n  }\n}\n"
    )


def nft(*args, batch=None):
    return subprocess.run(["/usr/sbin/nft", *args], input=batch, text=True,
                          capture_output=True, timeout=15, check=True).stdout


def fingerprint(table):
    return hashlib.sha256(nft("-j", "list", "table", "inet", table).encode()).hexdigest()


def delete_table(table):
    tables = json.loads(nft("-j", "list", "tables"))["nftables"]
    if any(entry.get("table", {}).get("family") == "inet"
           and entry.get("table", {}).get("name") == table for entry in tables):
        nft("delete", "table", "inet", table)


def namespace_action(action, bridge, payload):
    table = table_name(bridge)
    if action == "hold":
        delete_table(table)
        nft("-f", "-", batch=rules(bridge, networks(payload["denied"]), networks(payload["allowed"])))
        print(fingerprint(table), flush=True)
        sys.stdin.buffer.read(1)
    elif action == "verify":
        print(fingerprint(table))
    elif action == "clean":
        delete_table(table)
    else:
        raise ValueError("Invalid sandbox network operation")


def netns_args(action, bridge, payload=None):
    return ("unshare", "--rootless-netns", "/usr/bin/python3", str(Path(__file__).resolve()),
            action, bridge, json.dumps(payload))


@contextmanager
def protected_network(env, bridge, denied, allowed):
    args = netns_args("hold", bridge, {"denied": denied, "allowed": allowed})
    # Hold a reference until Podman attaches the container to the same namespace.
    process = subprocess.Popen(["/usr/bin/podman", *args], env=env, text=True,
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL)
    try:
        if not select.select([process.stdout], [], [], 30)[0]:
            raise RuntimeError("Personal sandbox firewall setup timed out")
        receipt = process.stdout.readline().strip()
        if not re.fullmatch(r"[a-f0-9]{64}", receipt):
            raise RuntimeError("Personal sandbox firewall setup failed")
        yield receipt
    finally:
        process.stdin.close()
        process.stdout.close()
        try:
            process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


if __name__ == "__main__":
    try:
        action, bridge, payload = sys.argv[1:]
        namespace_action(action, bridge, json.loads(payload))
    except (OSError, ValueError, subprocess.SubprocessError):
        sys.exit("Personal sandbox firewall operation failed")
