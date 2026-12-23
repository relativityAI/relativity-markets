"use client";

import type { Variants } from "motion/react";
import { motion, useAnimation } from "motion/react";
import type { HTMLAttributes } from "react";
import { forwardRef, useCallback, useImperativeHandle, useRef } from "react";

import { cn } from "@/lib/utils";

export interface StocksIconHandle {
  startAnimation: () => void;
  stopAnimation: () => void;
}

interface StocksIconProps extends HTMLAttributes<HTMLDivElement> {
  size?: number;
}

/** A rising trend line — hover lifts the line along its own path. */
const PATH_VARIANTS: Variants = {
  normal: { x: 0, y: 0 },
  animate: {
    x: [0, -1.5, 1.5, 0],
    y: [0, 1, -1.5, 0],
    transition: { duration: 0.55, times: [0, 0.25, 0.6, 1], stiffness: 260, damping: 18 },
  },
};

const StocksIcon = forwardRef<StocksIconHandle, StocksIconProps>(
  ({ onMouseEnter, onMouseLeave, className, size = 28, ...props }, ref) => {
    const controls = useAnimation();
    const isControlledRef = useRef(false);

    useImperativeHandle(ref, () => {
      isControlledRef.current = true;
      return {
        startAnimation: () => controls.start("animate"),
        stopAnimation: () => controls.start("normal"),
      };
    });

    const handleMouseEnter = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        if (isControlledRef.current) onMouseEnter?.(e);
        else controls.start("animate");
      },
      [controls, onMouseEnter],
    );

    const handleMouseLeave = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        if (isControlledRef.current) onMouseLeave?.(e);
        else controls.start("normal");
      },
      [controls, onMouseLeave],
    );

    return (
      <div
        className={cn(className)}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        {...props}
      >
        <motion.svg
          fill="none"
          height={size}
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          viewBox="0 0 24 24"
          width={size}
          xmlns="http://www.w3.org/2000/svg"
        >
          <motion.polyline points="22 7 13.5 15.5 8.5 10.5 2 17" animate={controls} variants={PATH_VARIANTS} />
          <motion.polyline points="16 7 22 7 22 13" animate={controls} variants={PATH_VARIANTS} />
        </motion.svg>
      </div>
    );
  },
);

StocksIcon.displayName = "StocksIcon";

export { StocksIcon };
