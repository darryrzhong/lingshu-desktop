// Lingshu workspace palette: architectural gallery neutrals inspired by studio canvas workbenches.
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
    accentFg: string,
    dark: boolean,
) {
    return {
        page, panel, control, muted, ink,
        accent, accentHover, accentPressed,
        accentFg,
        body: mix(muted, ink, 0.42),
        hover: mix(panel, ink, dark ? 0.055 : 0.045),
        selected: mix(panel, ink, dark ? 0.095 : 0.08),
        pressed: mix(panel, ink, dark ? 0.135 : 0.12),
        line: mix(panel, ink, dark ? 0.085 : 0.08),
        edge: mix(panel, ink, dark ? 0.18 : 0.16),
        focus: accent,
        inverse: dark ? page : panel,
        actionHover: mix(ink, panel, 0.08),
        actionPressed: mix(ink, panel, 0.16),
    };
}

export const workspacePalette = {
    light: palette("#f5f5f5", "#ffffff", "#f2f2f2", "#636363", "#171717", "#171717", "#2b2b2b", "#3d3d3d", "#ffffff", false),
    dark: palette("#111111", "#181818", "#222222", "#a1a1a1", "#f4f4f4", "#f4f4f4", "#e0e0e0", "#cccccc", "#111111", true),
};
