import { useEffect, useState } from "react";
import {
  AuthEnvironmentMaintainScope,
  type PoolFounderAction,
  type PoolFounderView,
  type PoolCeilings,
} from "@t3tools/contracts";
import { Checkbox } from "../components/ui/checkbox";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { isElectron } from "../env";
import { useEnvironmentScope } from "../state/session";
import { enrolmentRpc, relayKey, type RelayTarget } from "./enrolmentStore";
import { SeatRemovalSection } from "./SeatRemovalControls";
import { settleSeatRemovals } from "./seatRemovalStore";
import { offersPoolManagement, useEnterpriseFeed } from "./useEnterpriseFeed";
import { PageHeader } from "./ui/PageHeader";
import { Section } from "./ui/Section";

type Host = PoolFounderView["hosts"][number];
type Submit = (action: PoolFounderAction) => void;
function fields({ limits, sizes }: PoolCeilings): Record<string, string | number | boolean> {
  return {
    "Offer workspaces": limits.workspaces === "on",
    "Show holder and queue names": limits.showNames === "on",
    "Workspace seats": limits.workspaceLimits.max,
    "CPUs per workspace": limits.workspaceLimits.each.cpu,
    "Memory floor": limits.workspaceLimits.each.memory_floor,
    "Memory maximum": limits.workspaceLimits.each.memory_max,
    "Disk per workspace": limits.workspaceLimits.each.disk,
    "Tasks per workspace": limits.workspaceLimits.each.tasks,
    ...Object.fromEntries(
      Object.entries(limits.sandbox_slots).map(([name, slots]) => [`Sandbox ${name} slots`, slots]),
    ),
    ...Object.fromEntries(
      Object.entries(sizes).flatMap(([name, size]) => [
        [`Sandbox ${name} CPUs`, size.cpu],
        [`Sandbox ${name} memory`, size.memory],
        [`Sandbox ${name} disk`, size.disk],
      ]),
    ),
  };
}

function Limits({ host, submit }: { host: Host; submit: Submit }) {
  const local = host.local && fields(host.local);
  const effective = host.effective && fields(host.effective);
  const requested = fields(host.requested);
  return (
    <Section title={host.requested.limits.id}>
      <form
        className="p-3"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const value = (name: string) => String(data.get(name));
          const number = (name: string) => Number(value(name));
          submit({
            action: "limits",
            requested: {
              limits: {
                ...host.requested.limits,
                workspaces: data.has("Offer workspaces") ? "on" : "off",
                showNames: data.has("Show holder and queue names") ? "on" : "off",
                workspaceLimits: {
                  max: number("Workspace seats"),
                  each: {
                    cpu: number("CPUs per workspace"),
                    memory_floor: value("Memory floor"),
                    memory_max: value("Memory maximum"),
                    disk: value("Disk per workspace"),
                    tasks: number("Tasks per workspace"),
                  },
                },
                sandbox_slots: Object.fromEntries(
                  Object.keys(host.requested.limits.sandbox_slots).map((name) => [
                    name,
                    number(`Sandbox ${name} slots`),
                  ]),
                ),
              },
              sizes: Object.fromEntries(
                Object.keys(host.requested.sizes).map((name) => [
                  name,
                  {
                    cpu: number(`Sandbox ${name} CPUs`),
                    memory: value(`Sandbox ${name} memory`),
                    disk: value(`Sandbox ${name} disk`),
                  },
                ]),
              ),
            },
          });
        }}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                {["Resource", "Host file", "Effective", "Relay request"].map((title) => (
                  <th className="p-1" key={title}>
                    {title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Object.entries(requested).map(([name, value]) => {
                const numeric = typeof value === "number";
                const label = (setting: typeof value | undefined) =>
                  typeof setting === "boolean" ? (setting ? "On" : "Off") : setting;
                return (
                  <tr key={name} className="border-t">
                    <th scope="row" className="p-1 font-normal">
                      {name}
                    </th>
                    <td>{label(local?.[name]) ?? (local ? "Unavailable" : "Pending")}</td>
                    <td>{label(effective?.[name]) ?? (effective ? "Unavailable" : "Pending")}</td>
                    <td>
                      {typeof value === "boolean" ? (
                        <Checkbox
                          name={name}
                          aria-label={name}
                          defaultChecked={value}
                          disabled={!local}
                        />
                      ) : (
                        <Input
                          name={name}
                          aria-label={name}
                          type={numeric ? "number" : "text"}
                          min={0}
                          max={
                            numeric && typeof local?.[name] === "number"
                              ? Number(local[name])
                              : undefined
                          }
                          pattern={numeric ? undefined : "[1-9][0-9]{0,8}[KMG]"}
                          required
                          disabled={!local}
                          defaultValue={value}
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Button type="submit" disabled={!local}>
          Save limits
        </Button>
      </form>
    </Section>
  );
}

function SeatCommand({ personId }: { personId: string }) {
  const [command, setCommand] = useState("");
  return (
    <form
      className="space-y-2"
      onChange={() => setCommand("")}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        if (/^[A-Za-z0-9_-]{1,64}$/.test(personId))
          setCommand(
            "/opt/banneret-pool/banneret pool seat " +
              [
                personId,
                data.get("login"),
                Number(data.get("uid")),
                Number(data.get("port")),
                "--apply",
              ].join(" "),
          );
      }}
    >
      <p>Use the unused login, UID and port reserved by the host admin.</p>
      <div className="flex flex-wrap gap-2">
        <label>
          Login
          <Input name="login" pattern="[a-z][a-z0-9_]{0,24}" required />
        </label>
        <label>
          UID
          <Input name="uid" type="number" min={1000} max={59999} required />
        </label>
        <label>
          Seat port
          <Input name="port" type="number" min={20000} max={29999} required />
        </label>
        <Button type="submit">Show admin command</Button>
      </div>
      {command && <code className="block select-all break-all">{command}</code>}
    </form>
  );
}

function Controls({ target, company }: { target: RelayTarget; company: string }) {
  const [view, setView] = useState<PoolFounderView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const { environmentId, relayOrigin } = target;
  const key = relayKey(target);
  const show = (value: PoolFounderView) => {
    setView(value);
    settleSeatRemovals(key, value.seats);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the selected company's founder view on entry
  useEffect(() => {
    let active = true;
    void enrolmentRpc.poolFounder({ environmentId, relayOrigin }).then((result) => {
      if (!active) return;
      if (result.ok) {
        setView(result.value);
        settleSeatRemovals(key, result.value.seats);
      } else setError(result.message);
      setBusy(false);
    });
    return () => {
      active = false;
    };
  }, [environmentId, relayOrigin, key]);
  // A quiet read while a removal waits for the host: the page stays usable.
  const reread = async () => {
    const result = await enrolmentRpc.poolFounder({ environmentId, relayOrigin });
    if (result.ok) show(result.value);
  };
  const submit = async (action?: PoolFounderAction) => {
    setBusy(true);
    setError("");
    const result = await enrolmentRpc.poolFounder(target, action);
    if (result.ok) show(result.value);
    else setError(result.message);
    setBusy(false);
  };
  return (
    <fieldset disabled={busy} className="mx-auto w-full min-w-0 max-w-4xl space-y-4 p-4">
      <PageHeader title="Offer a machine">
        <Button variant="outline" size="sm" onClick={() => void submit()}>
          Refresh
        </Button>
      </PageHeader>
      {error && <p role="alert">{error}</p>}
      {!view && busy && <p role="status">Loading host requests...</p>}
      {view && (
        <>
          <Section title="Pending host enrolments" count={view.enrolments.length}>
            {view.enrolments.length === 0 && <p className="p-3">No hosts awaiting confirmation.</p>}
            {view.enrolments.map(({ hostId, pairingId }) => (
              <form
                key={pairingId}
                className="flex flex-wrap items-end gap-2 p-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit({
                    action: "confirm",
                    pairingId,
                    code: String(new FormData(event.currentTarget).get("code")),
                  });
                }}
              >
                <div>
                  <strong>{hostId}</strong>
                  <p className="font-mono text-xs text-muted-foreground">{pairingId}</p>
                </div>
                <label>
                  Code from host admin
                  <Input name="code" pattern="[A-Z2-7]{8}" required />
                </label>
                <Button type="submit">Confirm host</Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void submit({ action: "refuse", pairingId })}
                >
                  Refuse
                </Button>
              </form>
            ))}
          </Section>
          <Section title="Workspace requests" count={view.requests.length}>
            {view.requests.length === 0 && (
              <p className="p-3">No workspaces awaiting approval or setup.</p>
            )}
            {view.requests.map((w) => (
              <div key={w.requestId} className="space-y-2 border-b p-3">
                <p>
                  {w.personId} on {w.hostId}
                </p>
                {w.state === "asked" ? (
                  <Button
                    onClick={() => void submit({ action: "approve", requestId: w.requestId })}
                  >
                    Approve workspace
                  </Button>
                ) : (
                  <>
                    <strong>Approved for manual setup</strong>
                    <SeatCommand personId={w.personId} />
                  </>
                )}
              </div>
            ))}
          </Section>
          {view.seats && (
            <SeatRemovalSection
              target={target}
              company={company}
              hosts={view.hosts.map((host) => host.requested.limits.id)}
              seats={view.seats}
              reread={reread}
            />
          )}
          {view.hosts.map((host) => (
            <Limits key={JSON.stringify(host)} host={host} submit={submit} />
          ))}
        </>
      )}
    </fieldset>
  );
}
export function PoolFounderPage() {
  const company = useEnterpriseFeed();
  const permitted = useEnvironmentScope(
    company?.environmentId ?? null,
    AuthEnvironmentMaintainScope,
  );
  const me = company?.enrolment.me;
  if (!company || !me || !permitted || !offersPoolManagement(company)) return null;
  return (
    <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron}>
        {company.workspace.name} / Offer a machine
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Controls
          key={relayKey(company.target) + me.login}
          target={company.target}
          company={company.workspace.name}
        />
      </div>
    </SidebarInset>
  );
}
