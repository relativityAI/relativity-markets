import { Box, Flex, Text, Spinner, HStack, VStack } from "@/compat/ui";
import { MdCheck, MdClose } from "react-icons/md";
import { formatSeconds } from "@/utils";
import { motion, AnimatePresence } from "motion/react";
import { dur, ease } from "@/lib/motion";
import { useEffect, useState } from "react";

export type StepStatus = "pending" | "running" | "completed" | "failed" | "skipped";

/**
 * Share of a run's steps that are done — the completion figure shown while a
 * run is in flight. Returns null while the step list is still unknown, which
 * renders as an indeterminate bar rather than a made-up percentage.
 */
export function runProgressPct(steps?: { status: string }[] | null): number | null {
    if (!Array.isArray(steps) || steps.length === 0) return null;
    const done = steps.filter((s) => s.status === "completed" || s.status === "skipped").length;
    return Math.round((done / steps.length) * 100);
}

export interface RunStep {
    key: string;
    label: string;
    status: StepStatus;
    started_at: string | null;
    finished_at: string | null;
    duration_ms: number | null;
    detail?: string;
}

function formatMs(ms: number | null | undefined): string {
    if (ms == null) return "";
    return formatSeconds(Math.round(ms / 1000));
}

function StepIcon({ status }: { status: StepStatus }) {
    if (status === "running") {
        return <Spinner size="xs" borderWidth="2px" color="var(--accent-primary)" />;
    }
    if (status === "completed") {
        return (
            <Flex
                as={motion.div}
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ type: "spring", stiffness: 400, damping: 18 }}
                w="16px"
                h="16px"
                borderRadius="50%"
                align="center"
                justify="center"
                bg="var(--signal-positive)"
                flexShrink={0}
            >
                <MdCheck size={11} color="#fff" />
            </Flex>
        );
    }
    if (status === "failed") {
        return (
            <Flex
                as={motion.div}
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ type: "spring", stiffness: 400, damping: 18 }}
                w="16px"
                h="16px"
                borderRadius="50%"
                align="center"
                justify="center"
                bg="var(--signal-negative)"
                flexShrink={0}
            >
                <MdClose size={11} color="#fff" />
            </Flex>
        );
    }
    return (
        <Flex
            w="16px"
            h="16px"
            borderRadius="50%"
            align="center"
            justify="center"
            border={status === "skipped" ? "1px solid var(--hairline)" : "2px solid var(--hairline)"}
            flexShrink={0}
            opacity={status === "pending" ? 1 : 0.6}
        >
            {status === "skipped" && <Box w="6px" h="1.5px" bg="var(--ink-tertiary)" />}
        </Flex>
    );
}

function StepRow({ step, now }: { step: RunStep; now: number }) {
    let elapsedMs =
        step.status === "running" && step.started_at
            ? now - +new Date(step.started_at)
            : step.duration_ms;
    if (elapsedMs && elapsedMs < 0) elapsedMs = 0;
    const timeLabel =
        step.status === "running" || step.status === "completed" || step.status === "failed"
            ? formatMs(elapsedMs)
            : "";

    const labelColor =
        step.status === "running"
            ? "var(--ink-primary)"
            : step.status === "completed" || step.status === "skipped"
                ? "var(--ink-secondary)"
                : step.status === "failed"
                    ? "var(--signal-negative)"
                    : "var(--ink-tertiary)";

    return (
        <Flex as={motion.div} layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: dur.base, ease }} gap={2.5} align="flex-start">
            <Box mt="1px">
                <StepIcon status={step.status} />
            </Box>
            <Flex direction="column" gap={0.5} flex={1} minW={0}>
                <HStack gap={2} justify="space-between" align="baseline">
                    <Text fontSize="var(--text-label)" fontWeight={500} color={labelColor} lineHeight="short">
                        {step.label}
                    </Text>
                    {timeLabel && (
                        <Text
                            fontSize="var(--text-caption)"
                            fontFamily="var(--font-tabular)"
                            fontVariantNumeric="tabular-nums"
                            color={step.status === "running" ? "var(--ink-secondary)" : "var(--ink-tertiary)"}
                            whiteSpace="nowrap"
                        >
                            {step.status === "running" ? `${timeLabel} …` : timeLabel}
                        </Text>
                    )}
                </HStack>
                {step.detail && (
                    <Text fontSize="var(--text-caption)" color="var(--ink-tertiary)" lineHeight="short">
                        {step.detail}
                    </Text>
                )}
                {step.status === "pending" && !step.detail && (
                    <Text fontSize="var(--text-caption)" color="var(--ink-tertiary)" lineHeight="short">
                        Queued
                    </Text>
                )}
            </Flex>
        </Flex>
    );
}

export function RunSteps({ steps, now: externalNow }: { steps: RunStep[]; now: number }) {
    const [now, setNow] = useState(externalNow);

    useEffect(() => {
        const hasRunning = steps.some(s => s.status === "running");
        if (!hasRunning) return;
        const interval = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(interval);
    }, [steps]);

    return (
        <AnimatePresence mode="wait" initial={false}>
        {!steps || steps.length === 0 ? (
            <motion.div key="empty" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: dur.fast, ease }}>
                <HStack gap={1.5}>
                    <Spinner size="xs" borderWidth="2px" color="var(--accent-primary)" />
                    <Text fontSize="var(--text-label)" color="var(--ink-secondary)">
                        Run in progress…
                    </Text>
                </HStack>
            </motion.div>
        ) : (
            <motion.div key="steps" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: dur.base, ease }}>
                <VStack gap={3.5} align="stretch">
                    {steps.map((s) => (
                        <StepRow key={s.key} step={s} now={now} />
                    ))}
                </VStack>
            </motion.div>
        )}
        </AnimatePresence>
    );
}
