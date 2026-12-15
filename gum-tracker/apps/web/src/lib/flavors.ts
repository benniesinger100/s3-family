// How flavours look in the dashboard: a colour slot and a badge letter per flavour.
//
// Colours follow the flavour's place in gum.settings.flavors, never its rank in a day, so a
// flavour keeps its colour everywhere: slot 1 Peppermint (mint), slot 2 Wintermint (ice
// blue), then amber and lilac for flavours added later (styles.css, --flv-1 … --flv-4,
// checked for colour-blind separation on the card surface). Flavours past the fourth, or no
// longer in the list, share a neutral slate; pieces without a flavour get a dashed ring.
import { flavorBadges, flavorLabel } from '@gum/stats';

const SLOTS = 4;

export interface FlavorLook {
  /** "Peppermint", or "No flavour". */
  label: string;
  /** "P"; empty for no flavour. */
  badge: string;
  /** CSS class that sets --flv: flv-1 … flv-4, flv-other or flv-none. */
  cls: string;
}

export type FlavorLooks = (flavor: string | null | undefined) => FlavorLook;

/** A lookup for one flavour list (memoise it per list). */
export function flavorLooks(list: readonly string[]): FlavorLooks {
  const badges = flavorBadges(list);
  return (flavor) => {
    if (!flavor) return { label: flavorLabel(null), badge: '', cls: 'flv-none' };
    const i = list.indexOf(flavor);
    const badge = badges.get(flavor) ?? ([...flavor][0] ?? '?').toUpperCase();
    return { label: flavor, badge, cls: i >= 0 && i < SLOTS ? `flv-${i + 1}` : 'flv-other' };
  };
}

/** "4 Peppermint", "1 no flavour": a count with its flavour, for running text. */
export function countText(count: number, flavor: string | null | undefined): string {
  return `${count} ${flavor || 'no flavour'}`;
}
