import { z } from "zod";

export const THEME_COOKIE = "tema";
export const themeSchema = z.enum(["sistema", "chiaro", "scuro"]);
export type Theme = z.infer<typeof themeSchema>;

/**
 * Valore dell'attributo data-theme su <html>. Il sito è sempre a fondo bianco (richiesta del
 * 13/12/2026): non segue più il tema scuro del dispositivo. Resta scuro solo per chi lo sceglie
 * dal profilo; il vecchio valore «sistema» vale come chiaro.
 */
export function themeAttribute(theme: string | undefined): "light" | "dark" {
  return theme === "scuro" ? "dark" : "light";
}
