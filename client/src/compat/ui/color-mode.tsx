/**
 * Color mode — `useColorMode` over next-themes (which the app already uses;
 * index.html sets the class), plus the app-level `<Provider>` main.tsx wraps
 * the tree in.
 */
import { ThemeProvider, useTheme } from "next-themes";
import type { ThemeProviderProps } from "next-themes";

interface ColorModeProviderProps extends ThemeProviderProps {}

/** App-level provider: next-themes only — main.tsx wraps the whole tree. */
export function Provider(props: ColorModeProviderProps) {
    return <ThemeProvider attribute="class" disableTransitionOnChange {...props} />;
}

type ColorMode = "light" | "dark";

interface UseColorModeReturn {
    colorMode: ColorMode;
    setColorMode: (colorMode: ColorMode) => void;
    toggleColorMode: () => void;
}

export function useColorMode(): UseColorModeReturn {
    const { resolvedTheme, setTheme, forcedTheme } = useTheme();
    const colorMode = (forcedTheme || resolvedTheme || "light") as ColorMode;
    return {
        colorMode,
        setColorMode: setTheme,
        toggleColorMode: () => setTheme(resolvedTheme === "dark" ? "light" : "dark"),
    };
}
