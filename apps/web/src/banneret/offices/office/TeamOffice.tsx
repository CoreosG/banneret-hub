import type {
  BanneretBoardCard,
  BanneretBoardEntry,
  BanneretTeam,
  OfficeSummary,
} from "@t3tools/contracts";
import { officeMeetingUrlValid } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import {
  ExternalLinkIcon,
  LinkIcon,
  MaximizeIcon,
  MessageSquareIcon,
  MinusIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "../../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../../components/ui/menu";
import { readLocalApi } from "../../../localApi";
import { observeResize } from "../../../lib/observeResize";
import { cn } from "../../../lib/utils";
import type { RelayTarget } from "../../enrolmentStore";
import { toneProps } from "../../ui/tokens";
import { RobotActivity, activityText, useAgentActivity } from "../AgentActivity";
import { MeetingLinkDialog } from "../OfficeSettings";
import { useRoomChannel } from "../OfficeChat";
import { type AgentIndex, needsAgent, useAgentIndex, useAgentPage } from "../agentIndex";
import { useRoomsSessions } from "../useRoomsSessions";
import type { Theme } from "../sprites";
import { FITTED, ZOOM_STEP, clampPan, intersects, pixelRatio, zoomed, type Camera } from "./camera";
import type { Person } from "./layout";
import { officePaint } from "./paint";
import { roomInput, roomModels, personName, type RoomModel } from "./rooms";
import {
  LABEL_MIN_ZOOM,
  metrics,
  placeLabels,
  planStage,
  stageMargin,
  uiScale,
  type Measure,
  type StageInput,
} from "./stage";

type Room = OfficeSummary["rooms"][number];
type Office = NonNullable<BanneretTeam["office"]>;
type Props = {
  target: RelayTarget;
  office: Office;
  rooms: readonly Room[];
  boards: ReadonlyMap<string, BanneretBoardEntry>;
  people: readonly Person[];
  seatFor: (p: Person, board: string) => string | undefined;
  index: AgentIndex;
  viewer: string | undefined;
  hallway: boolean;
  /** The viewer may add and edit meeting links (`relay.admin`). */
  admin: boolean;
  /** The person whose panel is open. */
  selected: string | null;
  select: (person: Person) => void;
  /** Closes the person panel. */
  close: () => void;
  hasBoardDesk: (p: Person) => boolean;
  openList: (board: string | undefined) => void;
};

/** Up to this many people, a map below the label zoom still gives each person a named, focusable sprite. */
const NAMED_SPRITES_MAX = 60;

/** Text widths from a canvas, so a label's width is known before it is drawn. */
function textMeasure(): Measure {
  const context = document.createElement("canvas").getContext("2d")!;
  const known = new Map<string, number>();
  return (text, size, weight) => {
    const family = getComputedStyle(document.body).fontFamily;
    const key = [text, size, weight, family].join("|");
    let width = known.get(key);
    if (width === undefined) {
      context.font = `${weight} ${size}px ${family}`;
      width = context.measureText(text).width;
      known.set(key, width);
    }
    return width;
  };
}

function cardsOf(board: BanneretBoardEntry | undefined, login: string): BanneretBoardCard[] {
  return board?.board?.cards.filter((c) => c.lease?.holder.login === login) ?? [];
}

const meetingLinkOpens = (url: string) => (event: { preventDefault: () => void }) => {
  const api = readLocalApi();
  if (api) {
    event.preventDefault();
    void api.shell.openExternal(url);
  }
};

function RoomChip(props: {
  model: RoomModel;
  w: number;
  h: number;
  left: number;
  top: number;
  ui: number;
  link: string | undefined;
  admin: boolean;
  meeting: boolean;
  menu: boolean;
  chat: ReturnType<ReturnType<typeof useRoomChannel>>;
  edit: () => void;
  retry: (() => void) | undefined;
}) {
  const { model, link, chat } = props;
  const m = metrics(props.ui);
  return (
    <div
      role="group"
      aria-label={model.title}
      data-office-room={model.key}
      className="absolute z-10 flex items-center rounded-full border border-input bg-popover pr-0.5 pl-2 font-medium whitespace-nowrap shadow-sm"
      style={{
        left: props.left,
        top: props.top,
        width: props.w,
        height: props.h,
        fontSize: m.chipFont,
      }}
    >
      <span className="min-w-0 truncate">{model.title}</span>
      {link && (
        <span aria-hidden className="ml-1 grid place-items-center text-muted-foreground">
          <LinkIcon className="size-3" />
        </span>
      )}
      {link && <span className="sr-only">Has a meeting link</span>}
      {props.retry && (
        <button
          type="button"
          className="ml-1 text-muted-foreground underline"
          onClick={props.retry}
        >
          Retry
        </button>
      )}
      {props.menu && (
        <Menu>
          <MenuTrigger
            aria-label={`${model.title} menu`}
            data-office-target={model.key + "/room"}
            tabIndex={-1}
            render={<Button size="icon-micro" variant="ghost-muted" className="ml-auto" />}
          >
            <MoreHorizontalIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="center">
            {props.meeting && link && (
              <MenuItem
                render={
                  <a
                    href={link}
                    target="_blank"
                    rel="noreferrer"
                    onClick={meetingLinkOpens(link)}
                  />
                }
              >
                <LinkIcon aria-hidden />
                {model.boardId === null ? "Open office meeting link" : "Open meeting link"}
                <ExternalLinkIcon aria-hidden className="ms-auto size-3" />
              </MenuItem>
            )}
            {props.meeting && props.admin && (
              <MenuItem onClick={props.edit}>
                <PencilIcon aria-hidden />
                {link ? "Edit " : "Add "}
                {model.boardId === null ? "office meeting link…" : "meeting link…"}
              </MenuItem>
            )}
            {props.meeting && (link || props.admin) && chat && <MenuSeparator />}
            {chat?.kind === "channel" && (
              <MenuItem
                render={
                  <Link
                    to="/channels/$channelId"
                    params={{ channelId: chat.id }}
                    search={{ thread: undefined, message: undefined }}
                  />
                }
              >
                <MessageSquareIcon aria-hidden />
                Open room chat
              </MenuItem>
            )}
            {chat?.kind === "private" && (
              <MenuItem disabled>
                <MessageSquareIcon aria-hidden />A private channel
              </MenuItem>
            )}
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}

export default function TeamOffice(props: Props) {
  const { office, target, index } = props;
  const viewport = useRef<HTMLDivElement>(null);
  const canvasNode = useRef<HTMLCanvasElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const [size, resize] = useState({ width: 0, height: 0 });
  const [camera, setCamera] = useState<Camera>(FITTED);
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.classList.contains("dark") ? "dark" : "light",
  );
  const [visible, show] = useState(() => !document.hidden);
  const [palette, setPalette] = useState(() => ({ theme, paint: officePaint(theme) }));
  if (palette.theme !== theme) setPalette({ theme, paint: officePaint(theme) });
  const [measure] = useState(textMeasure);
  const [editing, edit] = useState<{ board: string | null; url: string | undefined } | null>(null);
  const activityFor = useAgentActivity();
  const channelOf = useRoomChannel();
  const indexState = useAgentIndex(index);
  const flags = office.flags;
  const meeting = flags.includes("meeting_links");
  const officeLink = office.summary.office.meetingUrl;

  const slots: { room: Room; boardId: string | null; revision: string | undefined }[] =
    props.rooms.map((room) => ({
      room,
      boardId: room.board,
      revision: office.files["team.room." + room.board],
    }));
  const hallwaySlot = {
    boardId: null,
    revision: office.files["team.hallway"],
    room: { board: "", active: 0, desks: 0, counts: office.summary.hallway.counts },
  };
  const everySlot = [...slots, hallwaySlot];
  const requests = everySlot.map((s) => ({
    key: s.boardId === null ? "team.hallway" : "team.room." + s.boardId,
    board: s.boardId,
    revision: s.revision,
  }));
  // The Hallway's file is read only when the relay counts an agent in it.
  const hasCounts = Object.values(office.summary.hallway.counts).some(Boolean);
  const { sessionsOf, retry } = useRoomsSessions(
    target,
    hasCounts ? requests : requests.slice(0, -1),
    visible,
  );
  const rules = {
    people: props.people,
    boards: props.boards,
    flags,
    viewer: props.viewer,
    seatFor: props.seatFor,
    hasBoardDesk: props.hasBoardDesk,
    working: (p: Person) => indexState.byPerson.get(p.id)?.counts.working,
    cardsOf,
  };
  const all = roomModels(
    everySlot.map((s, i) => ({
      room: s.room,
      boardId: s.boardId,
      sessions: sessionsOf(requests[i]!),
    })),
    rules,
  );
  const hallwayModel = all.at(-1)!;
  const showHallway =
    props.hallway &&
    (hallwayModel.desks.length > 0 || hasCounts || (meeting && (!!officeLink || props.admin)));
  const models = showHallway ? all : all.slice(0, -1);
  const rooms: Room[] = [...slots.map((s) => s.room), ...(showHallway ? [hallwaySlot.room] : [])];
  const links = models.map((model, i) => {
    const url = model.boardId === null ? officeLink : rooms[i]!.meetingUrl;
    return meeting && url && officeMeetingUrlValid(url) ? url : undefined;
  });
  const chats = models.map((model) =>
    model.boardId === null ? null : channelOf(model.boardId, model.title),
  );
  const menus = models.map(
    (model, i) => (meeting && (!!links[i] || props.admin)) || chats[i] !== null,
  );

  const ratio = pixelRatio(size.width, size.height, window.devicePixelRatio);
  const ui = uiScale(size.width);
  const input: StageInput = {
    rooms: models.map((model, i) =>
      roomInput(model, { link: !!links[i], menu: menus[i]! }, props.viewer, rooms[i]!),
    ),
    width: size.width,
    height: size.height,
    dpr: ratio,
    ui,
    measure,
    zoom: camera.mode === "manual" ? camera.zoom : null,
    columns: camera.mode === "manual" ? camera.columns : undefined,
    pan: camera.mode === "manual" ? camera.pan : undefined,
    reserve: { right: 0, bottom: 44 * ui },
  };
  // Planning searches many column counts, so it runs again only when something that places a room changes.
  const planKey = size.width === 0 ? "" : JSON.stringify([input, theme]);
  const [planned, setPlanned] = useState<{
    key: string;
    stage: ReturnType<typeof planStage>;
    labels: ReturnType<typeof placeLabels>;
  } | null>(null);
  if (size.width > 0 && planned?.key !== planKey) {
    const stage = planStage(input);
    setPlanned({ key: planKey, stage, labels: placeLabels(stage, input) });
  }
  const fresh = planned?.key === planKey ? planned : null;
  const stage = fresh?.stage;
  const labels = fresh?.labels;

  const m = metrics(ui);
  const fitted = camera.mode === "fitted";
  function zoomBy(factor: number, focus?: { x: number; y: number }) {
    if (!stage) return;
    setCamera((c) =>
      zoomed(
        c,
        factor,
        { zoom: stage.fit, columns: stage.columns },
        stage.origin,
        focus ?? { x: size.width / 2, y: size.height / 2 },
        stageMargin(ui),
        stage.zoom,
      ),
    );
  }
  function pan(dx: number, dy: number) {
    if (!stage) return;
    setCamera((c) =>
      c.mode === "fitted"
        ? c
        : {
            ...c,
            pan: clampPan(
              { x: stage.pan.x + dx, y: stage.pan.y + dy },
              stage.content,
              { width: size.width, height: size.height - 44 * ui },
              stageMargin(ui),
            ),
          },
    );
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe the map viewport, theme and document visibility
  useEffect(() => {
    const node = viewport.current!;
    const stopResize = observeResize(node, () => {
      const width = node.clientWidth,
        height = node.clientHeight;
      resize((c) => (c.width === width && c.height === height ? c : { width, height }));
    });
    const appearance = new MutationObserver(() =>
      setTheme(document.documentElement.classList.contains("dark") ? "dark" : "light"),
    );
    appearance.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    const visibility = () => show(!document.hidden);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      stopResize();
      appearance.disconnect();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  // The canvas and the HTML overlay both read the same plan, so a sprite and its hit box never drift apart.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- paint the planned rooms into the canvas
  useLayoutEffect(() => {
    const canvas = canvasNode.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || !stage || !visible) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;
    const { paint } = palette;
    for (const place of stage.places) {
      if (!intersects({ x: place.x, y: place.y, w: place.w, h: place.h }, size)) continue;
      const picture = paint.room(place.room.count, stage.frame.detail);
      ctx.drawImage(
        picture,
        0,
        0,
        picture.width,
        picture.height,
        Math.round(place.x * ratio),
        Math.round(place.y * ratio),
        place.w * ratio,
        place.h * ratio,
      );
      for (const s of place.sprites)
        ctx.drawImage(
          paint.sprite(s.tile.sprite, s.size / 24, theme, stage.frame.detail),
          s.left,
          s.top,
        );
    }
  }, [stage, palette, visible, ratio, size, theme]);

  function targets() {
    return Array.from(
      viewport.current?.querySelectorAll<HTMLElement>("[data-office-target]") ?? [],
    );
  }
  function focusTarget(button: HTMLElement) {
    button.focus({ preventScroll: true });
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus the target after panning mounts its button
  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    const found = targets().find((b) => b.dataset.officeTarget === pendingFocus.current);
    if (found) {
      found.focus({ preventScroll: true });
      pendingFocus.current = null;
    }
  });

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && props.selected) {
      props.close();
      return;
    }
    if (event.key === "+" || event.key === "=" || event.key === "-") {
      zoomBy(event.key === "-" ? 1 / ZOOM_STEP : ZOOM_STEP);
      event.preventDefault();
      return;
    }
    const all = targets();
    const current = all.find((b) => b === document.activeElement);
    const dir = (
      { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<
        string,
        [number, number]
      >
    )[event.key];
    if (!dir) return;
    event.preventDefault();
    if (!current) {
      if (all[0]) focusTarget(all[0]);
      return;
    }
    const centre = (b: HTMLElement) =>
      [b.offsetLeft + b.offsetWidth / 2, b.offsetTop + b.offsetHeight / 2] as const;
    const [cx, cy] = centre(current);
    const nearest = all
      .map((b) => {
        const [x, y] = centre(b);
        const dx = x - cx,
          dy = y - cy;
        return {
          b,
          along: dx * dir[0] + dy * dir[1],
          distance: Math.hypot(dx, dy) + Math.abs(dx * dir[1] - dy * dir[0]),
        };
      })
      .filter((v) => v.along > 0)
      .sort((a, b) => a.distance - b.distance)[0];
    if (nearest) focusTarget(nearest.b);
  }

  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef(0);
  function separation() {
    const [a, b] = touches.current.values();
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }
  const stageBox = { width: size.width, height: size.height };

  return (
    <div
      ref={viewport}
      role="group"
      aria-label="Office map. Use arrow keys to explore."
      tabIndex={0}
      onKeyDown={keys}
      data-layout="office-stage"
      data-office-zoom={stage ? stage.zoom.toFixed(3) : undefined}
      className="relative min-h-64 min-w-0 flex-1 touch-none overflow-clip rounded-lg border bg-muted/40"
      onWheel={(e) => {
        if (e.deltaY) {
          const box = e.currentTarget.getBoundingClientRect();
          zoomBy(e.deltaY > 0 ? 1 / ZOOM_STEP : ZOOM_STEP, {
            x: e.clientX - box.left,
            y: e.clientY - box.top,
          });
        }
      }}
      onPointerDown={(e) => {
        if (e.target instanceof Element && e.target.closest("button, a, [role=menuitem]")) return;
        touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        pinch.current = separation();
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const previous = touches.current.get(e.pointerId);
        if (!previous) return;
        touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const distance = separation();
        if (distance && pinch.current) {
          const factor = distance / pinch.current;
          if (factor > 1.2 || factor < 0.83) {
            zoomBy(factor > 1 ? ZOOM_STEP : 1 / ZOOM_STEP);
            pinch.current = distance;
          }
        } else pan(e.clientX - previous.x, e.clientY - previous.y);
      }}
      onLostPointerCapture={(e) => {
        touches.current.delete(e.pointerId);
        pinch.current = separation();
      }}
    >
      <canvas
        role="img"
        aria-label="Isometric team office"
        ref={canvasNode}
        width={Math.floor(size.width * ratio)}
        height={Math.floor(size.height * ratio)}
        className="absolute inset-0 size-full [image-rendering:pixelated]"
      />
      {visible &&
        stage &&
        labels &&
        stage.places.map((place, i) => {
          const model = models[i]!;
          if (
            !intersects(
              {
                x: place.chip.cx - place.chip.w / 2,
                y: place.chip.top,
                w: place.chip.w,
                h: place.h + 80,
              },
              stageBox,
            ) &&
            !intersects({ x: place.x, y: place.y, w: place.w, h: place.h }, stageBox)
          )
            return null;
          const room = rooms[i]!;
          return (
            <div key={model.key} data-room-layer={model.key}>
              <RoomChip
                model={model}
                w={place.chip.w}
                h={place.chip.h}
                left={place.chip.cx - place.chip.w / 2}
                top={place.chip.top}
                ui={ui}
                link={links[i]}
                admin={props.admin}
                meeting={meeting}
                menu={menus[i]!}
                chat={chats[i]!}
                edit={() => edit({ board: model.boardId, url: links[i] ?? room.meetingUrl })}
                retry={model.loaded === false ? () => retry(model.key) : undefined}
              />
              {place.sprites.map((s) => {
                const tile = s.tile;
                const owner = props.people.find((p) => p.id === tile.owner);
                if (!owner || tile.sprite.kind === "object") return null;
                // Below the label zoom the rooms stay clickable through their people; agents need a closer look.
                if (stage.zoom < LABEL_MIN_ZOOM && tile.sprite.kind !== "person") return null;
                const item =
                  tile.sprite.kind === "agent"
                    ? model.desks
                        .find((d) => d.person.id === owner.id)
                        ?.sessions.find((x) => x.id === tile.ref)
                    : undefined;
                const activity = item
                  ? activityFor({ handle: item.handle, machineId: item.machineId })
                  : undefined;
                const label =
                  tile.sprite.kind === "agent" && item
                    ? [item.provider + " · " + item.state, activity && activityText(activity)]
                        .filter(Boolean)
                        .join(" · ")
                    : personName(owner);
                const hit = {
                  left: s.box.x,
                  top: s.box.y,
                  width: s.box.w,
                  height: s.box.h,
                };
                // Below the label zoom a person has no label, so in a small office (a small window) the sprite
                // carries the name and the keyboard path. A large company keeps cheap spans: hundreds of buttons
                // would break the DOM budget, and the List names its people.
                if (
                  tile.sprite.kind === "person" &&
                  stage.zoom < LABEL_MIN_ZOOM &&
                  props.people.length <= NAMED_SPRITES_MAX
                )
                  return (
                    <button
                      key={`person/${tile.owner}`}
                      type="button"
                      tabIndex={-1}
                      aria-label={label}
                      aria-pressed={props.selected === owner.id}
                      data-office-sprite="person"
                      data-office-owner={tile.owner}
                      data-office-target={model.key + "/person/" + owner.id}
                      data-person-target={owner.id}
                      onClick={() => props.select(owner)}
                      className="absolute z-[1] rounded-sm outline-none hover:ring-2 hover:ring-ring/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      style={hit}
                    />
                  );
                // With labels, a person's own keyboard path is their label; the sprite is only a pointer target.
                if (tile.sprite.kind === "person")
                  return (
                    <span
                      key={`person/${tile.owner}`}
                      aria-hidden
                      data-office-sprite="person"
                      data-office-owner={tile.owner}
                      onClick={() => props.select(owner)}
                      className="absolute z-[1] cursor-pointer rounded-sm hover:ring-2 hover:ring-ring/60"
                      style={hit}
                    />
                  );
                return (
                  <button
                    key={`${tile.sprite.kind}/${tile.owner}/${tile.ref}`}
                    type="button"
                    tabIndex={-1}
                    aria-label={label}
                    data-office-sprite={tile.sprite.kind}
                    data-office-owner={tile.owner}
                    {...(item ? { "data-office-target": model.key + "/agent/" + item.id } : {})}
                    onClick={() => props.select(owner)}
                    className="group absolute z-[1] rounded-sm hover:ring-2 hover:ring-ring/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    style={hit}
                  >
                    {activity && <RobotActivity activity={activity} />}
                  </button>
                );
              })}
              {labels.labels
                .filter((l) => l.room === model.key)
                .map((l) => {
                  const person = props.people.find((p) => p.id === l.owner)!;
                  const tiny = l.mode === "tiny";
                  const sel = props.selected === person.id;
                  return (
                    <span key={l.owner}>
                      {l.bubble && (
                        <span
                          className="absolute z-[2] inline-flex items-center justify-center rounded-full bg-warning-foreground px-1.75 font-medium whitespace-nowrap text-background"
                          style={{
                            left: l.bubble.x,
                            top: l.bubble.y,
                            width: l.bubble.w,
                            height: l.bubble.h,
                            fontSize: m.font,
                          }}
                        >
                          {l.bubble.text}
                        </span>
                      )}
                      <button
                        type="button"
                        tabIndex={-1}
                        data-office-target={model.key + "/desk/" + person.id}
                        data-person-target={person.id}
                        aria-label={
                          personName(person) +
                          (l.desk.agents ? `, ${l.desk.agents} agents` : "") +
                          (l.bubble ? ", an agent is waiting on you" : "")
                        }
                        aria-pressed={sel}
                        onClick={() => props.select(person)}
                        {...(l.mode !== "full" ? { title: personName(person) } : {})}
                        {...(tiny && l.desk.presence
                          ? toneProps(
                              l.desk.presence === "available"
                                ? "ok"
                                : l.desk.presence === "focusing"
                                  ? "info"
                                  : l.desk.presence === "away"
                                    ? "warn"
                                    : "muted",
                              "edge",
                              "fg",
                            )
                          : {})}
                        className={cn(
                          "absolute z-[2] inline-flex items-center gap-1.25 rounded-md border border-input bg-popover/95 font-medium whitespace-nowrap shadow-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          sel && "ring-2 ring-ring",
                        )}
                        style={{
                          left: l.box.x,
                          top: l.box.y,
                          width: l.box.w,
                          height: l.box.h,
                          paddingInline: (tiny ? 4 : 6) * ui,
                          fontSize: m.font,
                          justifyContent: tiny ? "center" : undefined,
                        }}
                      >
                        {l.desk.presence && !tiny && (
                          <span
                            aria-hidden
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              l.desk.presence === "off" ? "border border-current" : "bg-current",
                            )}
                            {...toneProps(
                              l.desk.presence === "available"
                                ? "ok"
                                : l.desk.presence === "focusing"
                                  ? "info"
                                  : l.desk.presence === "away"
                                    ? "warn"
                                    : "muted",
                              "edge",
                              "fg",
                            )}
                            style={{ color: "var(--tone-fg)" }}
                          />
                        )}
                        <span className="min-w-0 truncate">{l.text}</span>
                        {l.desk.agents > 0 && (l.mode === "full" || l.mode === "first") && (
                          <span className="font-normal text-muted-foreground tabular-nums">
                            {l.desk.agents}
                          </span>
                        )}
                      </button>
                    </span>
                  );
                })}
              {model.more > 0 && (
                <button
                  type="button"
                  tabIndex={-1}
                  data-office-target={model.key + "/more"}
                  onClick={() => props.openList(model.boardId ?? undefined)}
                  className="absolute z-[2] -translate-x-1/2 rounded-md border border-input bg-popover/95 px-2 text-xs shadow-xs hover:bg-accent"
                  style={{ left: place.x + place.w / 2, top: place.y + place.h - 22 * ui }}
                >
                  {model.more} more
                </button>
              )}
            </div>
          );
        })}
      <div
        role="group"
        aria-label="Zoom"
        className="absolute right-3 bottom-3 z-20 flex gap-0.5 rounded-lg border border-input bg-popover p-0.5 shadow-sm"
      >
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Zoom out"
          disabled={fitted}
          onClick={() => zoomBy(1 / ZOOM_STEP)}
        >
          <MinusIcon aria-hidden />
        </Button>
        <Button
          size="xs"
          variant={fitted ? "secondary" : "ghost"}
          aria-pressed={fitted}
          onClick={() => setCamera(FITTED)}
        >
          <MaximizeIcon aria-hidden />
          Fit
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Zoom in"
          onClick={() => zoomBy(ZOOM_STEP)}
        >
          <PlusIcon aria-hidden />
        </Button>
      </div>
      {editing && (
        <MeetingLinkDialog
          target={target}
          board={editing.board}
          url={editing.url}
          close={() => edit(null)}
        />
      )}
      <Pager index={index} models={models} indexState={indexState} />
    </div>
  );
}

/** Pulls the next page of agent counts while a drawn person has none yet. */
function Pager(props: {
  index: AgentIndex;
  models: readonly RoomModel[];
  indexState: ReturnType<typeof useAgentIndex>;
}) {
  const needed = props.models.some((model) =>
    model.desks.slice(0, 12).some((d) => needsAgent(props.indexState, d.person.id)),
  );
  useAgentPage(props.index, needed);
  return null;
}
