import { describe, expect, it } from "vitest";
import { shiftRangeLabel } from "@/lib/export/timesheet-model";
import { themeAttribute } from "@/lib/theme";

describe("fondo sempre bianco", () => {
  it("il sito è chiaro salvo scelta esplicita «scuro»", () => {
    expect(themeAttribute(undefined)).toBe("light");
    // Il vecchio valore «sistema» non segue più il tema del dispositivo.
    expect(themeAttribute("sistema")).toBe("light");
    expect(themeAttribute("chiaro")).toBe("light");
    expect(themeAttribute("scuro")).toBe("dark");
    expect(themeAttribute("qualcosa")).toBe("light");
  });
});

describe("orario scritto per esteso (riga TURNO)", () => {
  it("un turno, un turno spezzato, nessun turno", () => {
    expect(shiftRangeLabel([{ start: "10:00", end: "19:00" }])).toBe("10–19");
    expect(shiftRangeLabel([{ start: "09:30", end: "18:30" }])).toBe("9:30–18:30");
    // In ordine d'inizio, anche se arrivano al contrario; i quarti d'ora restano.
    expect(
      shiftRangeLabel([
        { start: "14:15", end: "18:30" },
        { start: "09:30", end: "13:00" },
      ]),
    ).toBe("9:30–13 · 14:15–18:30");
    expect(shiftRangeLabel([])).toBe("");
  });
});
