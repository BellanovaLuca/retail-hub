import type { GridRow } from "@/components/spreadsheet";

/** Area che dà il colore alle voci in evidenza (i jolly stanno con il Vista). */
export type HighlightArea = "vista" | "sole";

/**
 * Aspetto di una voce «in evidenza» nel foglio di una persona: riga colorata con il colore
 * dell'area (Vista azzurro, Sole arancione), filo a sinistra e nome in grassetto.
 */
export function highlightedGridRow(
  area: HighlightArea,
): Pick<GridRow, "accentColor" | "className" | "headerClassName" | "labelClassName"> {
  return {
    accentColor: area === "vista" ? "var(--zone-vista)" : "var(--zone-sole)",
    className: area === "vista" ? "bg-vista/10" : "bg-sole/10",
    // L'intestazione resta ferma mentre le celle scorrono: il colore è mescolato al fondo, opaco.
    headerClassName:
      area === "vista"
        ? "bg-[color-mix(in_srgb,var(--zone-vista)_16%,var(--background))]"
        : "bg-[color-mix(in_srgb,var(--zone-sole)_16%,var(--background))]",
    labelClassName: "font-semibold",
  };
}
