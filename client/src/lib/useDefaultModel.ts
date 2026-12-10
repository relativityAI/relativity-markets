import { useEffect, useState } from "react";
import { AnalysisService } from "@/db";

/**
 * The key chain's resolved default model id (GET /models/default), fetched
 * once per session and cached at module level. Cards stored with
 * `llm: "default_llm"` display this real id instead of the words
 * "Default model".
 */

let cached: string | null = null;
let pending: Promise<string> | null = null;

function load(): Promise<string> {
    if (!pending) {
        pending = AnalysisService.getDefaultModel()
            .then((r: { model_id?: string }) => { cached = r?.model_id || ""; return cached; })
            .catch(() => { pending = null; return ""; });
    }
    return pending;
}

export function useDefaultModel(): string {
    const [id, setId] = useState(cached ?? "");
    useEffect(() => {
        let alive = true;
        if (cached === null) load().then((v) => { if (alive) setId(v); });
        return () => { alive = false; };
    }, []);
    return id;
}
