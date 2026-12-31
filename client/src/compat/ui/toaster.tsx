/**
 * `@/compat/ui` toaster — the toast API (`toaster.create({ title,
 * description, type })`), backed by the sonner instance App.tsx mounts.
 * The implementation lives in `@/components/ui/toaster`; this re-export is
 * the single door call sites import `toaster` through. (The `<Toaster />`
 * component itself is mounted by App.tsx from its own path.)
 */
export { toaster } from "@/components/ui/toaster";
