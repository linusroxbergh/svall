import { INTERRUPT_ACTIONS, type Blocker, type Refusal } from '@svall/protocol';

export type Interrupt = keyof typeof INTERRUPT_ACTIONS;
// the refusals a sheet answers itself by choosing the interrupt, and the box that then keeps it, worded for what it ends
export const interruptOf = (action: string): Interrupt | undefined => (Object.keys(INTERRUPT_ACTIONS) as Interrupt[]).find((k) => INTERRUPT_ACTIONS[k] === action);
export const KEPT: Record<Interrupt, string> = { agent: 'Interrupt it now', command: 'Move anyway and end it' };
// the interrupt: Escape at once
export const INTERRUPT_AFTER_MS = 0;

// every check a move failed, the first and the rest alike
export const blockersOf = (r: Refusal): Blocker[] => [r, ...(r.more ?? [])];
