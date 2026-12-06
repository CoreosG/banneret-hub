"""Host-side limits for the booking's signed control mode."""
import pwd

INSIDE = "inside"
OUTSIDE = "outside"
MODES = (INSIDE, OUTSIDE)
MODE_ENV = "BANNERET_SANDBOX_CONTROL=outside"


def control_facts(runner, seats=()):
    modes = runner.get("control", list(MODES))
    if (not isinstance(modes, list) or any(mode not in MODES for mode in modes)
            or len(set(modes)) != len(modes)):
        raise ValueError("runner.control must list unique sandbox control modes")
    if runner.get("noSeatBookings", "off") not in ("on", "off"):
        raise ValueError("runner.noSeatBookings must be on or off")
    accounts = runner.get("accounts", {})
    uids = {}
    owners_by_uid = {}
    for owner, login in accounts.items():
        try:
            uid = pwd.getpwnam(login).pw_uid
        except KeyError:
            continue
        if uid < 1000 or login.startswith("br-sbx-"):
            continue
        uids[owner] = uid
        owners_by_uid.setdefault(uid, set()).add(owner)
    for seat in seats:
        owners_by_uid.setdefault(seat["uid"], set()).add(seat["person"])
    return dict(control=modes, mappedOwners=sorted(
        owner for owner, uid in uids.items() if owners_by_uid[uid] == {owner}
    ))


def offer_mode(body, runner, policy):
    control = body.get("control", INSIDE)
    if control not in MODES:
        return None
    local_modes = runner.get("control", MODES)
    # A host is offered only inside until it reports support and receives a matching policy.
    if control in local_modes and control in policy.get("control", (INSIDE,)):
        return control
    return None


def runtime_arguments(job):
    if job.get("control") != OUTSIDE:
        return ["-e", "BANNERET_SANDBOX_CONTROL=inside"]
    if job.get("sign_ins") or job.get("mount_inodes") or job.get("missing_sign_ins"):
        raise RuntimeError("Outside sandboxes cannot have sign-ins")
    return ["--http-proxy=false", "-e", MODE_ENV]


def verify_outside(job, info):
    if job.get("control") != OUTSIDE:
        return
    runtime_arguments(job)
    if info.get("Mounts") or MODE_ENV not in (info.get("Config") or {}).get("Env", []):
        raise RuntimeError("Outside sandbox control or mounts changed")
