import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import { Box } from "@/compat/ui";
import { ChartFigure } from "./ChartFigure";
import "./reportMarkdown.css";
import "@/styles/almanac-report.css";

/** The agent's report file: markdown + raw HTML + chart blocks + inline SVG,
 *  rendered as written. Fenced ```chart blocks render as old-style figure-kit
 *  figures (Almanac design, hover crosshair/readouts); hand-written SVG from
 *  older runs renders as-is. */
export function ReportMarkdown({ markdown }: { markdown: string }) {
    return (
        <Box className="skill-md report-md almanac-report dom-economy">
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                rehypePlugins={[rehypeRaw]}
                components={{
                    pre({ children }: { children?: React.ReactNode }) {
                        const child: React.ReactNode = Array.isArray(children) ? children[0] : children;
                        const className: string = (child as { props?: { className?: string } })?.props?.className || "";
                        const raw = String((child as { props?: { children?: unknown } })?.props?.children ?? "");
                        if (/language-chart/.test(className) && raw.trim().startsWith("{")) {
                            return <ChartFigure raw={raw} />;
                        }
                        return <pre>{children}</pre>;
                    },
                }}
            >
                {markdown}
            </ReactMarkdown>
        </Box>
    );
}
