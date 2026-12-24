// Lingshu workspace palette: cool ink-slate neutrals with indigo-cyan brand accents.
function parseHex(color: string): [number, number, number] {
    return [
        Number.parseInt(color.slice(1, 3), 16),
        Number.parseInt(color.slice(3, 5), 16),
        Number.parseInt(color.slice(5, 7), 16),
    ];
}

function mix(base: string, ink: string, weight: number) {
    const [r1, g1, b1] = parseHex(base);
    const [r2, g2, b2] = parseHex(ink);
    const channel = (a: number, b: number) => Math.round(a * (1 - weight) + b * weight).toString(16).padStart(2, "0");
    return `#${channel(r1, r2)}${channel(g1, g2)}${channel(b1, b2)}`;
}

function palette(
    page: string,
    panel: string,
    control: string,
    muted: string,
    ink: string,
    accent: string,
    accentHover: string,
    accentPressed: string,
    dark: boolean,
) {
    return {
        page, panel, control, muted, ink,
        accent, accentHover, accentPressed,
        accentFg: "#ffffff",
        body: mix(muted, ink, 0.42),
        hover: mix(panel, ink, dark ? 0.07 : 0.08),
        selected: dark ? mix(panel, accent, 0.22) : mix(panel, accent, 0.12),
        pressed: dark ? mix(panel, accent, 0.3) : mix(panel, accent, 0.18),
        line: mix(panel, ink, dark ? 0.09 : 0.1),
        edge: mix(panel, ink, dark ? 0.2 : 0.2),
        focus: accent,
        inverse: dark ? page : panel,
        actionHover: mix(ink, panel, 0.08),
        actionPressed: mix(ink, panel, 0.16),
    };
}

export const workspacePalette = {
    light: palette("#f4f6fb", "#ffffff", "#ebf0f9", "#5b667d", "#111827", "#3b5bdb", "#314ec7", "#2840ab", false),
    dark: palette("#0b0e14", "#111622", "#192030", "#8f9bb3", "#eef2ff", "#4f6ef7", "#6380ff", "#3f5ce0", true),
};
