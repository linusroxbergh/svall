import { describe, expect, it } from 'vitest';
import { SINGLE, closeSide, fitRatio, fitsTwo, kindOf, loneSide, mainLeft, pick, showBrowser, shows, snapRatio, split, toggleBrowserRight } from '../src/panes.js';

describe('panes', () => {
  it('starts on one terminal pane', () => {
    expect(SINGLE).toEqual({ left: 'terminal' });
  });
  it('splits to a terminal beside whatever is open', () => {
    expect(split({ left: 'terminal' })).toEqual({ left: 'terminal', right: 'terminal2' });
    expect(split({ left: 'terminal2' })).toEqual({ left: 'terminal2', right: 'terminal' });
    expect(split({ left: 'files' })).toEqual({ left: 'files', right: 'terminal' });
    expect(split({ left: 'files', right: 'changes' })).toEqual({ left: 'files', right: 'changes' });
  });
  it('closing a side leaves the other one alone on the left', () => {
    expect(closeSide({ left: 'terminal', right: 'files' }, 'right')).toEqual({ left: 'terminal' });
    expect(closeSide({ left: 'terminal', right: 'files' }, 'left')).toEqual({ left: 'files' });
    expect(closeSide({ left: 'terminal' }, 'left')).toEqual({ left: 'terminal' });
  });
  it('picking Terminal beside a terminal opens the other one', () => {
    expect(pick({ left: 'terminal', right: 'browser' }, 'right', 'terminal')).toEqual({ left: 'terminal', right: 'terminal2' });
    expect(pick({ left: 'terminal2', right: 'browser' }, 'right', 'terminal')).toEqual({ left: 'terminal2', right: 'terminal' });
    expect(pick({ left: 'files', right: 'browser' }, 'right', 'terminal')).toEqual({ left: 'files', right: 'terminal' });
    expect(pick({ left: 'terminal', right: 'terminal2' }, 'right', 'terminal')).toEqual({ left: 'terminal', right: 'terminal2' });
  });
  it('picking what the other side shows swaps the two', () => {
    expect(pick({ left: 'terminal', right: 'browser' }, 'left', 'browser')).toEqual({ left: 'browser', right: 'terminal' });
    expect(pick({ left: 'files', right: 'changes' }, 'right', 'files')).toEqual({ left: 'changes', right: 'files' });
    expect(pick({ left: 'terminal' }, 'left', 'files')).toEqual({ left: 'files' });
  });
  it('the keys put the main terminal, or a kind, on the left, swapping rather than opening a second terminal', () => {
    expect(mainLeft({ left: 'files', right: 'terminal' }, 'terminal')).toEqual({ left: 'terminal', right: 'files' });
    expect(mainLeft({ left: 'terminal2', right: 'browser' }, 'terminal')).toEqual({ left: 'terminal', right: 'browser' });
    expect(mainLeft({ left: 'terminal', right: 'browser' }, 'browser')).toEqual({ left: 'browser', right: 'terminal' });
    expect(mainLeft({ left: 'terminal' }, 'changes')).toEqual({ left: 'changes' });
  });
  it("pick(panes, side, 'asks') behaves like the other non-terminal kinds", () => {
    expect(pick({ left: 'terminal' }, 'left', 'asks')).toEqual({ left: 'asks' });
    expect(pick({ left: 'terminal', right: 'files' }, 'right', 'asks')).toEqual({ left: 'terminal', right: 'asks' });
    expect(pick({ left: 'terminal', right: 'asks' }, 'left', 'asks')).toEqual({ left: 'asks', right: 'terminal' });
    expect(mainLeft({ left: 'terminal' }, 'asks')).toEqual({ left: 'asks' });
    expect(split({ left: 'asks' })).toEqual({ left: 'asks', right: 'terminal' });
    expect(kindOf('asks')).toBe('asks');
  });
  it('the browser key opens it on the right, closes it there, and turns a lone browser back to the terminal', () => {
    expect(toggleBrowserRight({ left: 'terminal' })).toEqual({ left: 'terminal', right: 'browser' });
    expect(toggleBrowserRight({ left: 'terminal', right: 'browser' })).toEqual({ left: 'terminal' });
    expect(toggleBrowserRight({ left: 'terminal', right: 'files' })).toEqual({ left: 'terminal', right: 'browser' });
    expect(toggleBrowserRight({ left: 'browser' })).toEqual({ left: 'terminal' });
    expect(toggleBrowserRight({ left: 'browser', right: 'files' })).toEqual({ left: 'files', right: 'browser' });
  });
  it('the address bar key makes the browser visible without moving it', () => {
    expect(showBrowser({ left: 'terminal' })).toEqual({ left: 'terminal', right: 'browser' });
    expect(showBrowser({ left: 'browser' })).toEqual({ left: 'browser' });
    expect(showBrowser({ left: 'terminal', right: 'files' })).toEqual({ left: 'terminal', right: 'browser' });
  });
  it('names kinds and membership', () => {
    expect(kindOf('terminal2')).toBe('terminal');
    expect(shows({ left: 'terminal', right: 'files' }, 'files')).toBe(true);
    expect(shows({ left: 'terminal' }, 'terminal2')).toBe(false);
  });
  it('keeps the divider between a quarter and three quarters, and snaps to the middle', () => {
    expect(snapRatio(0.1)).toBe(0.25);
    expect(snapRatio(0.9)).toBe(0.75);
    expect(snapRatio(0.515)).toBe(0.5);
    expect(snapRatio(0.6)).toBe(0.6);
  });
});

describe('two panes in a narrow card', () => {
  it('draws the asked ratio where it leaves both panes at 320px, and moves it only that far', () => {
    expect(fitRatio(0.5, 1000)).toBe(0.5);
    expect(fitRatio(0.25, 1000)).toBeCloseTo(0.32);
    expect(fitRatio(0.75, 1000)).toBeCloseTo(0.672);
    // the stop moves as the card narrows, and the ratio asked for comes back as it widens
    expect(fitRatio(0.25, 648)).toBeCloseTo(320 / 648);
    expect(fitRatio(0.25, 2000)).toBe(0.25);
  });
  it('holds two panes from 648px, the two and the divider', () => {
    expect(fitsTwo(648)).toBe(true);
    expect(fitsTwo(647)).toBe(false);
  });
  it('shows the side the last change filled, and keeps it through a swap', () => {
    expect(loneSide({ left: 'terminal' }, { left: 'terminal', right: 'browser' }, 'left')).toBe('right');
    expect(loneSide({ left: 'terminal', right: 'browser' }, { left: 'files', right: 'browser' }, 'right')).toBe('left');
    expect(loneSide({ left: 'terminal', right: 'browser' }, { left: 'browser', right: 'terminal' }, 'right')).toBe('right');
  });
});
