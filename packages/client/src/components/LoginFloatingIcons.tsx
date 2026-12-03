import { useEffect, useRef, useState } from 'react';
import { LogoMark } from '../design-system/components/layout/Logo';

/**
 * DayStream icons drifting across the sign-in screen behind the panel, like asteroids (owner, 3 Dec 2026):
 * each crosses the screen in a straight line at its own speed and angle until it leaves or hits another,
 * drifts one way in depth for the whole crossing (drawn larger and stronger when near, smaller and fainter
 * when far), spins clockwise or anticlockwise at its own speed or not at all,
 * and bounces off another icon at a similar depth like two billiard balls: their weight follows their
 * size, so momentum and energy are kept, and a glancing hit changes their spin. Moved by a small
 * physics loop (requestAnimationFrame), which the browser pauses while the tab is hidden. None when the
 * device asks for reduced motion, since the movement is the point.
 */

/** How many icons can be in the air at once; each one waits a random time before its next flight. */
const SLOTS = 10;
/** On-screen speed, pixels a second. */
const MIN_SPEED = 25;
const MAX_SPEED = 200;
/** Depth runs from 0 (far) to 1 (near); icons this close in depth can touch. */
const TOUCH_DEPTH = 0.18;
/** Spin limits, degrees a second. */
const MAX_SPIN = 240;

interface Body {
  id: number;
  x: number; y: number;      // centre, pixels
  vx: number; vy: number;    // pixels a second
  z: number; vz: number;     // depth 0..1, and its change a second
  angle: number; spin: number; // degrees, degrees a second
  size: number;              // pixels, as drawn at depth 1
  alpha: number;             // opacity at depth 1
  born: number;              // seconds
}

interface Slot { body: Body | null; nextAt: number }

const between = (min: number, max: number) => min + Math.random() * (max - min);
/** Drawn size relative to `size`, from far (0.35) to near (1.2). */
const scaleAt = (z: number) => 0.35 + 0.85 * z;
/** The icon's square is about two thirds of its box: the radius it touches with. */
const radiusOf = (b: Body) => b.size * scaleAt(b.z) * 0.33;
/** Weight follows size (area). */
const massOf = (b: Body) => b.size * b.size;

/** A new icon just outside one edge, heading across to the opposite edge. */
function newBody(id: number, now: number, width: number, height: number): Body {
  const size = Math.round(between(24, 96));
  const margin = size * 1.3;
  const edge = Math.floor(Math.random() * 4);
  const onEdge = (e: number): [number, number] => (e === 0 ? [between(0, width), -margin]
    : e === 1 ? [width + margin, between(0, height)]
      : e === 2 ? [between(0, width), height + margin] : [-margin, between(0, height)]);
  const [x, y] = onEdge(edge);
  const [tx, ty] = onEdge((edge + 2) % 4);
  const length = Math.hypot(tx - x, ty - y) || 1;
  const speed = between(MIN_SPEED, MAX_SPEED);
  // Depth goes one way only for the whole crossing (owner, 3 Dec 2026): from where it starts to where it
  // ends, nearer, further or level, so an icon never shrinks and then grows again.
  const zFrom = between(0.1, 1);
  const zTo = Math.random() < 0.2 ? zFrom : between(0.1, 1);
  // Not every icon turns (owner, 3 Dec 2026): about a third keep their angle until something hits them.
  const spin = Math.random() < 0.35 ? 0 : (Math.random() < 0.5 ? -1 : 1) * between(5, 90);
  return {
    id, x, y, vx: ((tx - x) / length) * speed, vy: ((ty - y) / length) * speed,
    z: zFrom, vz: (zTo - zFrom) / (length / speed),
    angle: between(0, 360), spin,
    size, alpha: between(0.12, 0.3), born: now,
  };
}

/** Gone: beyond an edge and still moving away (or adrift for too long). */
function gone(b: Body, now: number, width: number, height: number): boolean {
  const m = b.size * 1.5;
  return (b.x < -m && b.vx <= 0) || (b.x > width + m && b.vx >= 0)
    || (b.y < -m && b.vy <= 0) || (b.y > height + m && b.vy >= 0) || now - b.born > 180;
}

/** Two icons at a similar depth that touch bounce apart, elastically, and set each other spinning. */
function collide(a: Body, b: Body): void {
  if (Math.abs(a.z - b.z) > TOUCH_DEPTH) return;
  const dx = b.x - a.x; const dy = b.y - a.y;
  const distance = Math.hypot(dx, dy);
  const reach = radiusOf(a) + radiusOf(b);
  if (distance === 0 || distance >= reach) return;
  const nx = dx / distance; const ny = dy / distance;
  const ma = massOf(a); const mb = massOf(b);
  // Pushed apart by how much they overlap, the lighter one more, so they never stick together.
  const overlap = reach - distance;
  a.x -= nx * overlap * (mb / (ma + mb)); a.y -= ny * overlap * (mb / (ma + mb));
  b.x += nx * overlap * (ma / (ma + mb)); b.y += ny * overlap * (ma / (ma + mb));
  // Only when moving towards each other: swap momentum along the line between their centres.
  const an = a.vx * nx + a.vy * ny; const bn = b.vx * nx + b.vy * ny;
  if (an - bn <= 0) return;
  const an2 = (an * (ma - mb) + 2 * mb * bn) / (ma + mb);
  const bn2 = (bn * (mb - ma) + 2 * ma * an) / (ma + mb);
  a.vx += (an2 - an) * nx; a.vy += (an2 - an) * ny;
  b.vx += (bn2 - bn) * nx; b.vy += (bn2 - bn) * ny;
  // A glancing hit turns them: the sliding speed across the contact becomes spin, more for the lighter one.
  const slide = (a.vx - b.vx) * -ny + (a.vy - b.vy) * nx;
  const toDegrees = 180 / Math.PI;
  a.spin = Math.max(-MAX_SPIN, Math.min(MAX_SPIN, a.spin - (slide / radiusOf(a)) * toDegrees * 0.3 * (mb / (ma + mb))));
  b.spin = Math.max(-MAX_SPIN, Math.min(MAX_SPIN, b.spin - (slide / radiusOf(b)) * toDegrees * 0.3 * (ma / (ma + mb))));
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function LoginFloatingIcons() {
  // Which icons exist (and their drawn size); their movement is written straight to the elements each frame.
  const [shown, setShown] = useState<Array<{ id: number; size: number } | null>>(() => Array(SLOTS).fill(null));
  const elements = useRef(new Map<number, HTMLSpanElement>());

  useEffect(() => {
    if (prefersReducedMotion()) return undefined;
    let nextId = 0;
    let frame = 0;
    let last = performance.now() / 1000;
    // The first icon comes in straight away; the others join over the first several seconds.
    const slots: Slot[] = Array.from({ length: SLOTS }, (_, i) => ({ body: null, nextAt: last + (i === 0 ? between(0, 0.5) : between(1, 14)) }));
    const publish = () => setShown(slots.map((s) => (s.body ? { id: s.body.id, size: s.body.size } : null)));

    const step = () => {
      const now = performance.now() / 1000;
      // A long pause (a hidden tab) is not caught up in one jump.
      const dt = Math.min(now - last, 0.05);
      last = now;
      const width = window.innerWidth; const height = window.innerHeight;
      let changed = false;
      for (const s of slots) {
        if (!s.body && now >= s.nextAt) { s.body = newBody(++nextId, now, width, height); changed = true; }
      }
      const bodies = slots.map((s) => s.body).filter((b): b is Body => !!b);
      for (const b of bodies) {
        b.x += b.vx * dt; b.y += b.vy * dt;
        b.z += b.vz * dt;
        // A bounce can make the crossing longer: at the nearest or farthest it stays there, never turns back.
        if (b.z < 0.05 || b.z > 1) { b.z = Math.max(0.05, Math.min(1, b.z)); b.vz = 0; }
        b.angle = (b.angle + b.spin * dt) % 360;
      }
      for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) collide(bodies[i], bodies[j]);
      for (const s of slots) {
        if (s.body && gone(s.body, now, width, height)) { s.body = null; s.nextAt = now + between(0.5, 9); changed = true; }
      }
      if (changed) publish();
      for (const b of bodies) {
        const el = elements.current.get(b.id);
        if (!el) continue;
        el.style.transform = `translate(${(b.x - b.size / 2).toFixed(1)}px, ${(b.y - b.size / 2).toFixed(1)}px) rotate(${b.angle.toFixed(1)}deg) scale(${scaleAt(b.z).toFixed(3)})`;
        el.style.opacity = (b.alpha * (0.55 + 0.45 * b.z)).toFixed(3);
        el.style.zIndex = String(Math.round(b.z * 100)); // nearer icons pass in front
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <>
      {shown.map((icon) => icon && (
        <span
          key={icon.id}
          className="login-backdrop__icon"
          ref={(el) => { if (el) elements.current.set(icon.id, el); else elements.current.delete(icon.id); }}
          style={{ width: icon.size, height: icon.size, opacity: 0 }}
        >
          <LogoMark size={icon.size} />
        </span>
      ))}
    </>
  );
}
