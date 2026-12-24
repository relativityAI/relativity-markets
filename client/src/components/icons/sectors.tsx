"use client";

import type { Variants } from "motion/react";
import { motion, useAnimation } from "motion/react";
import type { HTMLAttributes } from "react";
import { forwardRef, useCallback, useImperativeHandle, useRef } from "react";

import { cn } from "@/lib/utils";

export interface SectorsIconHandle {
  startAnimation: () => void;
  stopAnimation: () => void;
}

interface SectorsIconProps extends HTMLAttributes<HTMLDivElement> {
  size?: number;
}

/** A pie splitting into slices — hover fans them apart, settles back. */
const PATH_VARIANTS: Variants = {
  normal: { rotate: 0, scale: 1 },
  animate: {
    rotate: [0, 0, 12, -6, 0],
    scale: [1, 1.08, 1.08, 1.03, 1],
    transition: { duration: 0.6, times: [0, 0.15, 0.4, 0.7, 1], stiffness: 240, damping: 18 },
  },
};

const SectorsIcon = forwardRef<SectorsIconHandle, SectorsIconProps>(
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
          <motion.path
            d="M21.21 15.89A10 10 0 1 1 8 2.83"
            animate={controls}
            variants={PATH_VARIANTS}
          />
          <motion.path d="M22 12A10 10 0 0 0 12 2v10z" animate={controls} variants={PATH_VARIANTS} />
        </motion.svg>
      </div>
    );
  },
);

SectorsIcon.displayName = "SectorsIcon";

export { SectorsIcon };
