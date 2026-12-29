// Whether the phone layout applies: in narrow windows, and on touch screens that are low, such as a phone on its side.
// The stylesheet does not repeat this rule: App.ts puts the class "phone" on the page.
const rule = globalThis.matchMedia?.('(max-width: 700px), (pointer: coarse) and (max-height: 500px)');
export const isPhone = () => !!rule?.matches;
export const onPhone = (changed: () => void) => rule?.addEventListener('change', changed);

/** Left out of the phone layout is what needs a precise pointer: mesh editing, drawing, the Joint tool, keys and brain weights. This line stands where it would be. */
export const largerScreen = (what: string) => `${what} needs a larger screen, such as a tablet.`;

/** Whether the main pointer is a finger, also on a tablet. */
export const isTouch = () => !!globalThis.matchMedia?.('(pointer: coarse)').matches;
