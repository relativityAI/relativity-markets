"use client";

import type { Variants } from "motion/react";
import { motion, useAnimation } from "motion/react";
import type { HTMLAttributes } from "react";
import { forwardRef, useCallback, useImperativeHandle, useRef } from "react";

import { cn } from "@/lib/utils";

export interface BotIconHandle {
  startAnimation: () => void;
  stopAnimation: () => void;
}

interface BotIconProps extends HTMLAttributes<HTMLDivElement> {
  size?: number;
}

/** The whole bot lifts a pixel and settles — the body carries the antenna,
 *  so the two never come apart. */
const BODY_VARIANTS: Variants = {
  normal: {
    y: 0,
  },
  animate: {
    y: [0, -1.2, 0],
    transition: {
      duration: 0.55,
      ease: "easeInOut",
      times: [0, 0.4, 1],
    },
  },
};

/** The antenna nods off its base — the pivot is the point where the rod
 *  meets the head (the path's own bottom-right), so it swings instead of
 *  spinning. */
const ANTENNA_VARIANTS: Variants = {
  normal: {
    rotate: 0,
    originX: "100%",
    originY: "100%",
  },
  animate: {
    rotate: [0, 16, -8, 0],
    originX: "100%",
    originY: "100%",
    transition: {
      duration: 0.6,
      ease: "easeInOut",
      times: [0, 0.3, 0.65, 1],
    },
  },
};

const BotIcon = forwardRef<BotIconHandle, BotIconProps>(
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
        if (isControlledRef.current) {
          onMouseEnter?.(e);
        } else {
          controls.start("animate");
        }
      },
      [controls, onMouseEnter]
    );

    const handleMouseLeave = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        if (isControlledRef.current) {
          onMouseLeave?.(e);
        } else {
          controls.start("normal");
        }
      },
      [controls, onMouseLeave]
    );

    return (
      <div
        className={cn(className)}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        {...props}
      >
        <svg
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
          {/* One group for the head and its rod: the bob moves both, the
              nod turns only the rod. */}
          <motion.g
            animate={controls}
            initial="normal"
            variants={BODY_VARIANTS}
          >
            <motion.path
              d="M12 8V4H8"
              variants={ANTENNA_VARIANTS}
            />
            <rect width="16" height="12" x="4" y="8" rx="2" />
            <path d="M2 14h2" />
            <path d="M20 14h2" />
            <path d="M15 13v2" />
            <path d="M9 13v2" />
          </motion.g>
        </svg>
      </div>
    );
  }
);

BotIcon.displayName = "BotIcon";

export { BotIcon };
