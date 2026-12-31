/**
 * @/compat/ui — the app's single UI seam: layout primitives and the few
 * form controls still used, over plain React + Radix, plus the toaster and
 * color mode the app mounts. Every symbol here has exactly one import door:
 * this module. The toaster's implementation lives in
 * `@/components/ui/toaster` (App.tsx mounts `<Toaster />` from there).
 */
export {
    Box,
    Flex,
    Center,
    Text,
    Heading,
    Spinner,
} from "./primitives";
export { Button, Switch } from "./components";
export { toaster } from "./toaster";
export { Provider, useColorMode } from "./color-mode";
