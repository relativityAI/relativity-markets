import type { ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { BookOpen, CalendarClock, List, Plus } from "lucide-react";
import { PageDesk, type DeskTab } from "@/components/shared/PageDesk";

/**
 * The Workspace's desk: one rail for the whole workspace — Create (the agent
 * form), Manage (the agents table), Schedule (every scheduled agent) and
 * Plugins & Skills (the knowledge table, which is also its route). Both
 * sections render this shell, so the rail never moves and the title bar names
 * where you are.
 */

export type WorkspaceSection = "agents" | "knowledge";

const TAB_PATH: Record<string, string> = {
    create: "/workspace/agents/new",
    manage: "/workspace/agents",
    schedule: "/workspace/agents?tab=schedule",
    knowledge: "/workspace/knowledge",
};

export function workspaceTabs(counts?: { schedule?: number }): DeskTab[] {
    return [
        { key: "create", label: "Create", icon: Plus, testid: "workspace-tab-create" },
        { key: "manage", label: "Manage", icon: List, testid: "workspace-tab-manage" },
        {
            key: "schedule",
            label: "Schedule",
            icon: CalendarClock,
            count: counts?.schedule,
            testid: "workspace-tab-schedule",
        },
        { key: "knowledge", label: "Plugins & Skills", icon: BookOpen, testid: "workspace-tab-knowledge" },
    ];
}

export default function WorkspaceDesk({
    section,
    scheduleCount,
    children,
}: {
    section: WorkspaceSection;
    /** Scheduled-agent count on the Schedule drawer, when it is known. */
    scheduleCount?: number;
    children: ReactNode;
}) {
    const { pathname } = useLocation();
    const navigate = useNavigate();
    const [params] = useSearchParams();

    const onAgents = pathname.startsWith("/workspace/agents");
    const creating = onAgents && (pathname.endsWith("/agents/new") || pathname.endsWith("/edit"));
    const scheduling = onAgents && params.get("tab") === "schedule";

    const active =
        section === "knowledge" ? "knowledge" : creating ? "create" : scheduling ? "schedule" : "manage";

    return (
        <PageDesk
            title={section === "agents" ? "Agents" : "Knowledge"}
            tabs={workspaceTabs({ schedule: scheduleCount })}
            active={active}
            railLabel="Workspace sections"
            testid="workspace-rail"
            onSelect={(key) => navigate(TAB_PATH[key] ?? "/workspace/agents")}
        >
            {children}
        </PageDesk>
    );
}
