// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachineId } from '@svall/protocol';
import type { HomeLink } from '../../src/store/fleet.js';
import { bridge, call, freshStore, retryHome, sent, store } from './harness.js';
import { FleetUpgradeBanner, HomeBanner, ReleaseBanner } from '../../src/HomeBanner.js';
import { TerminalArea } from '../../src/TerminalArea.js';
import { FleetUpgradeSheet } from '../../src/FleetUpgradeSheet.js';
import { followFleetUpgrade } from '../../src/fleetUpgrade.js';

vi.mock('../../src/boot.js', async () => (await import('./harness.js')).bootModule());

const ME = 'aaaaaaaa-0000-4000-8000-000000000000' as MachineId;
const HOME = 'bbbbbbbb-0000-4000-8000-000000000000' as MachineId;
const VIA = { machine: ME, home: HOME, name: 'studio' };

beforeEach(() => { freshStore(); retryHome.mockClear(); call.mockReset(); });
afterEach(cleanup);

const standingIn = (home: Omit<HomeLink, 'name'>) => {
  store.getState().setVia(VIA);
  store.getState().setHome({ name: 'studio', ...home });
};

describe('the banner of a home this window cannot follow', () => {
  it('says nothing on a Mac that is the home, or while it follows the far one, or has yet to hear', () => {
    const { container, rerender } = render(<HomeBanner />);
    expect(container.textContent).toBe('');
    store.getState().setVia({ ...VIA, online: true });
    store.getState().setHome({ name: 'studio', state: 'connected' });
    rerender(<HomeBanner />);
    expect(screen.queryByTestId('home-banner')).toBeNull();
    store.getState().setVia(VIA);
    store.getState().setHome({ name: 'studio', state: 'connecting' });
    rerender(<HomeBanner />);
    expect(screen.queryByTestId('home-banner')).toBeNull();
  });

  it('names a home out of reach, the age of the copy shown, and asks again for a person', () => {
    store.getState().setFleet({ ...store.getState().fleet, machines: { [HOME]: { name: 'studio', reachable: false, since: 0, snapshot: { version: 1, at: new Date('2026-11-04T10:00:00').getTime() } } } });
    standingIn({ state: 'unreachable' });
    render(<HomeBanner />);
    expect(screen.getByTestId('home-banner').textContent).toMatch(/^studio is not reachable\. Showing the fleet as of [^;]*; robots on this Mac keep working\.Try again$/);
    // dated as Machines dates a check, with no year
    expect(screen.getByTestId('home-age').textContent).not.toMatch(/2026/);
    expect(screen.getByTestId('home-banner').querySelector('b')!.textContent).toBe('studio is not reachable.');
    expect(screen.queryByTestId('home-detail')).toBeNull();
    expect(screen.getByTestId('home-age').className).toBe('banner-sub');
    expect(screen.getByTestId('home-banner').querySelector('small')).toBeNull();
    fireEvent.click(screen.getByTestId('home-retry'));
    expect(retryHome).toHaveBeenCalledTimes(1);
  });

  it('takes no second press while it asks, and says it is trying', async () => {
    let answer!: () => void;
    retryHome.mockImplementationOnce(() => new Promise<void>((resolve) => { answer = resolve; }));
    standingIn({ state: 'unreachable' });
    render(<HomeBanner />);
    const button = screen.getByTestId('home-retry') as HTMLButtonElement;
    fireEvent.click(button);
    expect([button.textContent, button.disabled]).toEqual(['Trying…', true]);
    await act(async () => answer());
    expect([button.textContent, button.disabled]).toEqual(['Try again', false]);
  });

  it.each([
    ['another fleet', 'mismatch', 'studio holds a different fleet than this Mac expects (x… there, y… here)', 'studio holds a different fleet than this Mac expects.', 'x… there, y… here'],
    ['another machine', 'machine', 'studio answered with machineId x, not y', 'studio answered with machineId x, not y.', undefined],
  ] as const)('shows %s in the words the daemon gives, the ids it compared in a tip, and goes to no other home', (_what, state, detail, said, tip) => {
    standingIn({ state, detail });
    render(<HomeBanner />);
    // a fact and what the window shows meanwhile, as the other banners
    expect(screen.getByTestId('home-banner').textContent).toBe(`${said} Robots on this Mac keep working.Try again`);
    expect(screen.getByTestId('home-banner').querySelector('b')!.dataset.tip).toBe(tip);
    expect(screen.queryByTestId('home-detail')).toBeNull();
    expect(screen.queryByTestId('home-upgrade')).toBeNull();
  });

  it('names a refused login with what to do, with no upgrade to press', async () => {
    standingIn({ state: 'auth', detail: 'run ssh ada@studio once in a terminal, then try again' });
    render(<HomeBanner />);
    expect(screen.getByTestId('home-banner').textContent).toBe('This Mac cannot log in to studio. Run ssh ada@studio once in a terminal, then try again.CopyTry again');
    // the command alone is mono, whole, and Copy beside the buttons copies it for a terminal on this Mac
    expect([...screen.getByTestId('home-detail').querySelectorAll('code')].map((c) => c.textContent)).toEqual(['ssh ada@studio']);
    bridge.present = true;
    try { await act(async () => { fireEvent.click(screen.getByTestId('home-copy')); }); } finally { bridge.present = false; }
    expect(sent).toContainEqual({ type: 'copy', text: 'ssh ada@studio' });
    expect(screen.getByTestId('home-copy').textContent).toBe('Copied');
    expect(screen.getByTestId('home-retry')).toBeTruthy();
    expect(screen.queryByTestId('home-upgrade')).toBeNull();
  });

  it('a copy the clipboard refuses says why and never Copied', async () => {
    standingIn({ state: 'auth', detail: 'run ssh ada@studio once in a terminal, then try again' });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('Write permission denied.')) }, configurable: true });
    try {
      render(<HomeBanner />);
      await act(async () => { fireEvent.click(screen.getByTestId('home-copy')); });
      expect(screen.getByTestId('home-copy').textContent).toBe('Copy');
      expect(store.getState().toast).toMatchObject({ text: 'Not copied: Write permission denied.', tone: 'error' });
    } finally {
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    }
  });

  it('offers to upgrade a home behind this Mac, with both releases, runs host upgrade, and asks again once it ends', async () => {
    call.mockImplementation((m: string) => Promise.resolve(m === 'system.info' ? { release: '0.21' } : {}));
    standingIn({ state: 'version', release: '0.20', detail: 'studio runs an older Svall than this Mac (0.20, here 0.21); upgrade it to reach its robots' });
    render(<HomeBanner />);
    await waitFor(() => expect(screen.getByTestId('home-banner').textContent).toBe('studio runs an older Svall than this Mac. 0.20 there, 0.21 here.Upgrade studioTry again'));
    fireEvent.click(screen.getByTestId('home-upgrade'));
    expect(sent).toContainEqual({ type: 'host.start', op: 'upgrade', args: { name: HOME } });
    expect((screen.getByTestId('home-upgrade') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('home-upgrade').textContent).toBe('Upgrading studio…');
    expect(retryHome).not.toHaveBeenCalled();
    store.getState().hostDone('upgrade', 0);
    await waitFor(() => expect(retryHome).toHaveBeenCalledTimes(1));
  });

  it('says a version the page found itself in the card\'s words', () => {
    standingIn({ state: 'version' });
    render(<HomeBanner />);
    expect(screen.getByTestId('home-banner').textContent).toMatch(/^studio runs another version of Svall/);
  });

  it('says an upgrade failed in its own words, a tool\'s behind them, and leaves the button', async () => {
    standingIn({ state: 'version', release: '0.20' });
    render(<HomeBanner />);
    fireEvent.click(screen.getByTestId('home-upgrade'));
    store.getState().hostStep('upgrade', { step: 'release', status: 'fail', detail: 'this build publishes no companion for linux-x64' } as never);
    store.getState().hostDone('upgrade', 1);
    await waitFor(() => expect(screen.getByTestId('home-upgrade-failed').textContent).toBe('this build publishes no companion for linux-x64.'));
    expect(screen.getByTestId('home-upgrade-failed').className).toBe('banner-sub');
    expect((screen.getByTestId('home-upgrade') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByTestId('home-upgrade'));
    store.getState().hostStep('upgrade', { step: 'install', status: 'fail', detail: 'the install did not finish: svall setup exited 1: no space left on device' } as never);
    store.getState().hostDone('upgrade', 1);
    await waitFor(() => expect(screen.getByTestId('home-upgrade-failed').textContent).toBe('the install did not finish: svall setup.'));
    expect(screen.getByTestId('home-upgrade-failed').dataset.tip).toBe('exited 1: no space left on device');

    fireEvent.click(screen.getByTestId('home-upgrade'));
    store.getState().hostStep('upgrade', { step: 'install', status: 'fail', detail: 'the install did not finish', raw: 'E: dpkg was interrupted' } as never);
    store.getState().hostDone('upgrade', 1);
    await waitFor(() => expect(screen.getByTestId('home-upgrade-failed').dataset.tip).toBe('E: dpkg was interrupted'));
  });

  it('names a home ahead of this Mac, with both releases and no upgrade to press', async () => {
    call.mockImplementation((m: string) => Promise.resolve(m === 'system.info' ? { release: '0.21' } : {}));
    standingIn({ state: 'version', newer: true, release: '0.22', detail: 'studio runs a newer Svall than this Mac (0.22, here 0.21); update Svall on this Mac' });
    render(<HomeBanner />);
    await waitFor(() => expect(screen.getByTestId('home-banner').textContent).toBe('studio runs a newer Svall than this Mac. 0.22 there, 0.21 here.Try again'));
    expect(screen.queryByTestId('home-upgrade')).toBeNull();
  });

  it('says why it cannot run there in the daemon\'s words when there is no release to name', () => {
    standingIn({ state: 'version', detail: 'this Mac does not know where svall is on studio; enrol it again with svall fleet enroll-worker there' });
    render(<HomeBanner />);
    expect(screen.getByTestId('home-banner').textContent).toBe('this Mac does not know where svall is on studio; enrol it again with svall fleet enroll-worker there.Upgrade studioTry again');
    expect(call).not.toHaveBeenCalledWith('system.info', {});
  });
});

describe('the fallback view of a far robot', () => {
  it('shows its last screen under the home\'s name, and this machine\'s robot its terminal', async () => {
    const { fleet } = store.getState();
    store.getState().setFleet({ ...fleet, robots: { ...fleet.robots, c1: { ...fleet.robots.c1, machine: ME } } });
    store.getState().setVia(VIA);
    const { rerender } = render(<TerminalArea id="c0" />);
    expect(screen.getByText('studio is not reachable')).toBeTruthy();
    rerender(<TerminalArea id="c1" />);
    expect(screen.queryByText('studio is not reachable')).toBeNull();
  });
});

describe('the banner of machines on another release than this Mac', () => {
  const W = 'cccccccc-0000-4000-8000-000000000000' as MachineId;
  const B = 'dddddddd-0000-4000-8000-000000000000' as MachineId;
  const workers = (machines: Record<string, object>) => store.getState().setFleet({ ...store.getState().fleet, machines: machines as never });
  const online = (release = 'v1.8.0') => {
    call.mockImplementation((m: string) => Promise.resolve(m === 'system.info' ? { release } : {}));
    store.getState().setStatus('online');
  };

  it('says nothing while every machine that answers runs this Mac\'s release, or this Mac runs a development build', async () => {
    workers({ [W]: { name: 'vault', reachable: true, since: 0, release: 'v1.8.0' }, [B]: { name: 'gone', reachable: false, since: 0, release: 'v0.27.0' } });
    online();
    const { container } = render(<ReleaseBanner />);
    await waitFor(() => expect(store.getState().release).toBe('v1.8.0'));
    expect(container.textContent).toBe('');
    act(() => { store.getState().setRelease('dev'); workers({ [W]: { name: 'vault', reachable: true, since: 0, release: 'v1.5.0' } }); });
    expect(container.textContent).toBe('');
  });

  it('names a worker behind this Mac with both releases, offers its Upgrade once the ssh route is known, which opens the machine and runs host upgrade', async () => {
    workers({ [W]: { name: 'vault', reachable: true, since: 0, release: 'v1.5.0' } });
    online();
    render(<ReleaseBanner />);
    // no Upgrade while this Mac's list is unread, or could not be read
    await waitFor(() => expect(screen.getByTestId('release-banner').textContent).toBe('vault runs an older Svall than this Mac. v1.5.0 there, v1.8.0 here.'));
    expect(sent).toContainEqual({ type: 'host.list' });
    act(() => store.getState().setMachines([], 'machines.json: unreadable'));
    expect(screen.queryByTestId('release-upgrade')).toBeNull();
    act(() => store.getState().setMachines([{ name: 'vault', id: W, ssh: 'ada@vault', platform: 'linux-x64' }]));
    expect(screen.getByTestId('release-banner').textContent).toBe('vault runs an older Svall than this Mac. v1.5.0 there, v1.8.0 here.Upgrade vault');
    expect(screen.getByTestId('release-banner').dataset.state).toBe('older');
    fireEvent.click(screen.getByTestId('release-upgrade'));
    expect(sent).toContainEqual({ type: 'host.start', op: 'upgrade', args: { name: W } });
    expect(store.getState().hostOpen).toBe(true);
    expect(screen.getByTestId('release-upgrade').textContent).toBe('Upgrading vault…');
    store.getState().hostStep('upgrade', { step: 'release', status: 'fail', detail: 'this build publishes no companion for linux-x64' } as never);
    store.getState().hostDone('upgrade', 1);
    await waitFor(() => expect(screen.getByTestId('release-failed').textContent).toBe('this build publishes no companion for linux-x64.'));
  });

  it('is one banner for several, the far home first, whose Upgrade all asks, says robots keep running, and upgrades them in turn', async () => {
    store.getState().setVia({ ...VIA, online: true });
    store.getState().setHome({ name: 'studio', state: 'connected', release: 'v1.5.0' });
    workers({ [W]: { name: 'vault', reachable: true, since: 0, release: 'v1.7.0' }, [ME]: { name: 'mac', reachable: true, since: 0, release: 'v1.8.0' } });
    store.getState().setMachines([{ name: 'studio', id: HOME, ssh: 'ada@studio', platform: 'linux-x64' }, { name: 'vault', id: W, ssh: 'ada@vault', platform: 'linux-x64', far: true }]);
    online();
    const unfollow = followFleetUpgrade({ store, bridge });
    render(<><ReleaseBanner /><FleetUpgradeBanner /><FleetUpgradeSheet /></>);
    await waitFor(() => expect(screen.getByTestId('release-banner').textContent)
      .toBe('2 machines run an older Svall than this Mac. studio on v1.5.0 and vault on v1.7.0; v1.8.0 here.Upgrade all…'));
    // Esc lets the ask go, and the focus back to Upgrade all
    screen.getByTestId('release-upgrade-all').focus();
    fireEvent.click(screen.getByTestId('release-upgrade-all'));
    fireEvent.keyDown(screen.getByTestId('fleet-upgrade').querySelector('.modal')!, { key: 'Escape' });
    expect(screen.queryByTestId('fleet-upgrade')).toBeNull();
    expect(store.getState().fleetUpgrade).toBeUndefined();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('release-upgrade-all')));
    fireEvent.click(screen.getByTestId('release-upgrade-all'));
    expect(screen.getByTestId('fleet-upgrade').querySelector('.modal-title')!.textContent).toBe('Upgrade the fleet to v1.8.0');
    expect(screen.getByTestId('fleet-upgrade-order').textContent).toBe("studio and vault get this Mac's release, one at a time, studio first as its workers take its release. Robots keep running through each upgrade.");
    expect(sent.filter((m) => m.type === 'host.start')).toEqual([]);
    fireEvent.click(screen.getByTestId('fleet-upgrade-go'));
    expect(screen.queryByTestId('fleet-upgrade')).toBeNull();
    expect(sent.filter((m) => m.type === 'host.start')).toEqual([{ type: 'host.start', op: 'upgrade', args: { name: HOME } }]);
    expect(screen.queryByTestId('release-banner')).toBeNull();
    expect(screen.getByTestId('fleet-upgrade-banner').textContent).toBe('Upgrading the fleet to v1.8.0. studio, 1 of 2.');
    // the home restarts on its new release: the run's banner stays while the window has lost it
    act(() => { store.getState().setVia(VIA); store.getState().hostStep('upgrade', { step: 'probe', status: 'ok', detail: 'answers' }); store.getState().hostDone('upgrade', 0); });
    await waitFor(() => expect(screen.getByTestId('fleet-upgrade-banner').textContent).toBe('Upgrading the fleet to v1.8.0. studio is upgraded; waiting for it to answer on v1.8.0 before vault.'));
    act(() => { store.getState().setVia({ ...VIA, online: true }); store.getState().setHome({ name: 'studio', state: 'connected', release: 'v1.8.0' }); });
    await waitFor(() => expect(sent.filter((m) => m.type === 'host.start').at(-1)).toEqual({ type: 'host.start', op: 'upgrade', args: { name: W } }));
    act(() => {
      store.getState().hostStep('upgrade', { step: 'probe', status: 'warn', detail: 'does not answer' });
      store.getState().hostStep('upgrade', { step: 'rollback', status: 'ok', detail: 'back on v1.7.0' });
      store.getState().hostDone('upgrade', 1);
    });
    expect(screen.getByTestId('fleet-upgrade-banner').textContent).toBe("The fleet's upgrade stopped at vault. Does not answer; back on v1.7.0. studio runs v1.8.0.Upgrade all…Dismiss");
    fireEvent.click(screen.getByTestId('fleet-upgrade-dismiss'));
    expect(screen.queryByTestId('fleet-upgrade-banner')).toBeNull();
    unfollow();
    // a home this window cannot follow is the home banner's alone
    act(() => store.getState().setVia(VIA));
    expect(screen.queryByTestId('release-banner')).toBeNull();
  });

  it('reads a newer machine as this Mac\'s to update, with the update offered once there is one', async () => {
    workers({ [W]: { name: 'vault', reachable: true, since: 0, release: 'v1.9.0' } });
    online();
    render(<ReleaseBanner />);
    await waitFor(() => expect(screen.getByTestId('release-banner').textContent).toBe('vault runs a newer Svall than this Mac. v1.9.0 there, v1.8.0 here. Update Svall on this Mac.'));
    act(() => store.getState().setUpdate('1.9.0'));
    expect(screen.getByTestId('release-banner').textContent).toBe('vault runs a newer Svall than this Mac. v1.9.0 there, v1.8.0 here.Update to 1.9.0');
  });

  it('names the older and the newer machines together, this Mac\'s update first', async () => {
    store.getState().setVia({ ...VIA, online: true });
    store.getState().setHome({ name: 'studio', state: 'connected', release: 'v1.5.0' });
    workers({ [W]: { name: 'vault', reachable: true, since: 0, release: 'v1.9.0' } });
    store.getState().setMachines([{ name: 'studio', id: HOME, ssh: 'ada@studio', platform: 'linux-x64' }]);
    online();
    render(<ReleaseBanner />);
    await waitFor(() => expect(screen.getByTestId('release-banner').textContent)
      .toBe('2 machines run another Svall than this Mac. studio on v1.5.0 and vault on v1.9.0; v1.8.0 here. Update Svall on this Mac first.'));
    expect(screen.queryByTestId('release-upgrade')).toBeNull();
    act(() => store.getState().setUpdate('1.9.0'));
    fireEvent.click(screen.getByTestId('release-update'));
    expect(sent).toContainEqual({ type: 'update.install' });
  });

  it('asks a worker that dials in to update itself, with no upgrade from here', async () => {
    workers({ [W]: { name: 'laptop', reachable: true, since: 0, release: 'v1.5.0' } });
    store.getState().setMachines([{ name: 'laptop', id: W, platform: 'darwin-arm64' }]);
    online();
    render(<ReleaseBanner />);
    await waitFor(() => expect(screen.getByTestId('release-detail').textContent).toBe('v1.5.0 there, v1.8.0 here. Update Svall on laptop.'));
    expect(screen.queryByTestId('release-upgrade')).toBeNull();
  });
});
