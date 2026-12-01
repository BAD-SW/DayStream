import { CSSProperties, useCallback, useEffect, useRef, useState } from 'react';
import { LogoMark } from '../design-system/components/layout/Logo';

/** How many icons can be in the air at once; each one waits a random time before its next flight. */
const SLOTS = 5;

type FlightStyle = CSSProperties & Record<`--${string}`, string>;

interface Flight {
  id: number;
  size: number;
  style: FlightStyle;
}

function between(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

/** A point on one edge of the screen, just outside it. Edges: 0 top, 1 right, 2 bottom, 3 left. */
function edgePoint(edge: number, width: number, height: number, margin: number): [number, number] {
  if (edge === 0) return [between(0, width), -margin];
  if (edge === 1) return [width + margin, between(0, height)];
  if (edge === 2) return [between(0, width), height + margin];
  return [-margin, between(0, height)];
}

/** One trip across the screen: in at one edge, out at the opposite one, at its own speed, angle and spin. */
function newFlight(id: number): Flight {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const size = Math.round(between(24, 96));
  const margin = size * 1.5;
  const fromEdge = Math.floor(Math.random() * 4);
  const [fx, fy] = edgePoint(fromEdge, width, height, margin);
  const [tx, ty] = edgePoint((fromEdge + 2) % 4, width, height, margin);
  const speed = between(25, 200); // pixels a second
  const seconds = Math.hypot(tx - fx, ty - fy) / speed;
  const tilt = between(-45, 45);
  return {
    id,
    size,
    style: {
      opacity: Number(between(0.12, 0.3).toFixed(2)),
      animationDuration: `${seconds.toFixed(1)}s`,
      '--login-icon-from-x': `${fx.toFixed(0)}px`,
      '--login-icon-from-y': `${fy.toFixed(0)}px`,
      '--login-icon-to-x': `${tx.toFixed(0)}px`,
      '--login-icon-to-y': `${ty.toFixed(0)}px`,
      '--login-icon-spin-from': `${tilt.toFixed(0)}deg`,
      '--login-icon-spin-to': `${(tilt + between(-120, 120)).toFixed(0)}deg`,
    },
  };
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * DayStream icons drifting across the sign-in screen behind the panel, one to several at a time, each
 * at its own speed and angle. None when the device asks for reduced motion, since the movement is the point.
 */
export function LoginFloatingIcons() {
  const [flights, setFlights] = useState<(Flight | null)[]>(() => Array<Flight | null>(SLOTS).fill(null));
  const nextId = useRef(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const launchLater = useCallback((slot: number, minSeconds: number, maxSeconds: number) => {
    const timer = setTimeout(() => {
      nextId.current += 1;
      const flight = newFlight(nextId.current);
      setFlights((current) => current.map((f, i) => (i === slot ? flight : f)));
    }, between(minSeconds, maxSeconds) * 1000);
    timers.current.push(timer);
  }, []);

  useEffect(() => {
    if (prefersReducedMotion()) return undefined;
    // The first icon comes in straight away; the others join over the first several seconds.
    for (let slot = 0; slot < SLOTS; slot += 1) launchLater(slot, slot === 0 ? 0 : 1, slot === 0 ? 0.5 : 14);
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, [launchLater]);

  const landed = (slot: number) => {
    setFlights((current) => current.map((f, i) => (i === slot ? null : f)));
    launchLater(slot, 0.5, 9);
  };

  return (
    <>
      {flights.map((flight, slot) => flight && (
        <span
          key={flight.id}
          className="login-backdrop__icon"
          style={flight.style}
          onAnimationEnd={() => landed(slot)}
        >
          <LogoMark size={flight.size} />
        </span>
      ))}
    </>
  );
}
