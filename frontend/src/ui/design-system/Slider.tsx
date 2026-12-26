import * as SliderPrimitive from "@radix-ui/react-slider";
import { cn } from "./cn";

export interface SliderProps {
  value: number[];
  onValueChange: (val: number[]) => void;
  min: number;
  max: number;
  step?: number;
  minStepsBetweenThumbs?: number;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
}

export function Slider({
  value,
  onValueChange,
  min,
  max,
  step = 1,
  minStepsBetweenThumbs = 1,
  disabled,
  className,
  "aria-label": ariaLabel,
}: SliderProps) {
  return (
    <SliderPrimitive.Root
      value={value}
      onValueChange={onValueChange}
      min={min}
      max={max}
      step={step}
      minStepsBetweenThumbs={minStepsBetweenThumbs}
      disabled={disabled}
      aria-label={ariaLabel}
      className={cn(
        "group relative flex w-full touch-none select-none items-center py-2",
        disabled && "opacity-45",
        className,
      )}
    >
      <SliderPrimitive.Track className="relative h-[4px] w-full grow overflow-hidden rounded-full bg-[var(--bg-track)] ring-1 ring-inset ring-[var(--border)]">
        <SliderPrimitive.Range className="absolute h-full rounded-full bg-gradient-to-r from-[#2563eb] to-[#60a5fa]" />
      </SliderPrimitive.Track>
      {value.map((_, i) => (
        <SliderPrimitive.Thumb
          key={i}
          className="block h-[14px] w-[14px] cursor-pointer rounded-full border-2 border-[var(--accent)] bg-[var(--bg-surface)] shadow-[0_1px_4px_rgba(0,0,0,0.4)] transition-[transform,box-shadow] duration-150 hover:scale-110 hover:shadow-[0_0_0_4px_var(--accent-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        />
      ))}
    </SliderPrimitive.Root>
  );
}
