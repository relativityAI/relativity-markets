"use client";

import type { Variants } from "motion/react";
import { motion, useAnimation } from "motion/react";
import type { HTMLAttributes } from "react";
import { forwardRef, useCallback, useImperativeHandle, useRef } from "react";

import { cn } from "@/lib/utils";

export interface PortfolioIconHandle {
  startAnimation: () => void;
  stopAnimation: () => void;
}

interface PortfolioIconProps extends HTMLAttributes<HTMLDivElement> {
  size?: number;
}

/** A briefcase — hover tips the handle, like picking it up. */
const PATH_VARIANTS: Variants = {
  normal: { rotate: 0, y: 0 },
  animate: {
    rotate: [0, -6, 4, 0],
    y: [0, -1.5, 0, 0],
    transition: { duration: 0.55, times: [0, 0.3, 0.65, 1], stiffness: 250, damping: 17 },
  },
};

const PortfolioIcon = forwardRef<PortfolioIconHandle, PortfolioIconProps>(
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
          <motion.rect width="20" height="14" x="2" y="7" rx="2" animate={controls} variants={PATH_VARIANTS} />
          <motion.path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" animate={controls} variants={PATH_VARIANTS} />
        </motion.svg>
      </div>
    );
  },
);

PortfolioIcon.displayName = "PortfolioIcon";

export { PortfolioIcon };
