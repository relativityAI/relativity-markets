/**
 * modelPrefs — the LLM list and the key chain's default model, fetched once
 * per session behind a module cache.
 *
 * Both requests are guarded: a service double that doesn't implement them
 * reads as "no models / no default", never as a crash, and a rejected call
 * never poisons the cache for the rest of the session.
 */

import { useEffect, useState } from "react";
import { AnalysisService } from "@/db";

/** The provider prefix carries no information the logo doesn't — cut it. */
export function shortModelId(id: string): string {
    const parts = id.split("/");
    return parts.length > 1 ? parts.slice(1).join("/") : id;
}

let modelsCache: string[] | null = null;
let modelsPending: Promise<string[]> | null = null;

function loadModels(): Promise<string[]> {
    if (!modelsPending) {
        modelsPending = (async () => {
            try {
                const data: unknown = await AnalysisService.getAvailableModels();
                modelsCache = Array.isArray(data) ? data.map(String) : [];
            } catch {
                modelsCache = [];
            }
            return modelsCache;
        })();
    }
    return modelsPending;
}

/** The configured LLM ids (GET /models), fetched once for the session. */
export function useModels(): string[] {
    const [models, setModels] = useState<string[]>(() => modelsCache ?? []);
    useEffect(() => {
        let alive = true;
        loadModels().then((m) => {
            if (alive) setModels(m);
        });
        return () => {
            alive = false;
        };
    }, []);
    return models;
}

let defaultCache: string | null = null;
let defaultPending: Promise<string> | null = null;

function loadDefault(): Promise<string> {
    if (!defaultPending) {
        defaultPending = (async () => {
            try {
                const res: unknown = await AnalysisService.getDefaultModel();
                defaultCache = (res as { model_id?: string })?.model_id || "";
            } catch {
                defaultCache = "";
            }
            return defaultCache;
        })();
    }
    return defaultPending;
}

/** The default model id (GET /models/default) — "" while unknown or none. */
export function useDefaultModelId(): string {
    const [id, setId] = useState(() => defaultCache ?? "");
    useEffect(() => {
        let alive = true;
        if (defaultCache === null) {
            loadDefault().then((v) => {
                if (alive) setId(v);
            });
        }
        return () => {
            alive = false;
        };
    }, []);
    return id;
}
