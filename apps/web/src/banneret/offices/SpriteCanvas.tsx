import { useEffect, useRef } from "react";
import { drawSprite, personForLogin, spriteSize } from "./sprites";

/** One sprite of the office art, painted at `px` CSS pixels and at least twice that in device pixels. */
export function SpriteCanvas(props: {
  sprite: Parameters<typeof drawSprite>[1];
  scale: number;
  px: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dpr = typeof window === "undefined" ? 1 : Math.max(2, window.devicePixelRatio || 1);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- paint the character into its canvas
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;
    const k = (props.px * dpr) / spriteSize;
    ctx.scale(k, k);
    drawSprite(
      ctx,
      props.sprite,
      0,
      0,
      props.scale,
      document.documentElement.classList.contains("dark") ? "dark" : "light",
      "full",
    );
  }, [props.sprite, props.scale, props.px, dpr]);
  return (
    <canvas
      ref={ref}
      aria-hidden
      width={props.px * dpr}
      height={props.px * dpr}
      className="shrink-0 [image-rendering:pixelated]"
      style={{ width: props.px, height: props.px }}
    />
  );
}

/** A person's character in a small tile. */
export function PersonAvatar({ login, size }: { login: string; size: number }) {
  return (
    <span
      className="grid shrink-0 place-items-center overflow-hidden rounded-lg bg-muted"
      style={{ width: size, height: size }}
    >
      <SpriteCanvas sprite={personForLogin(login)} scale={1} px={size} />
    </span>
  );
}
