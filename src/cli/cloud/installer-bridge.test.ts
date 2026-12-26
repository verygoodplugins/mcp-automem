import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ensureRailwayCli,
  parsePodChoice,
  provisionViaInstaPodsLink,
  provisionViaRailway,
  validateApiKeyAnswer,
  validateEndpointAnswer,
} from './installer-bridge.js';
import type { CloudDeployment, CloudProvider } from './types.js';

const promptMocks = vi.hoisted(() => ({
  promptSelect: vi.fn(async () => {
    throw new Error('promptSelect should not run');
  }),
  promptConfirm: vi.fn(async () => {
    throw new Error('promptConfirm should not run');
  }),
  promptPassword: vi.fn(async () => {
    throw new Error('promptPassword should not run');
  }),
  promptText: vi.fn(async () => {
    throw new Error('promptText should not run');
  }),
}));

vi.mock('../ui/prompts.js', () => ({
  cancelable: (promise: Promise<unknown>) => promise,
  // Captions write to stdout only — a no-op keeps test output clean.
  promptCaption: () => {},
  ...promptMocks,
}));

const deployments: CloudDeployment[] = [
  { name: 'automem-prod', endpoint: 'https://automem-prod.example' },
  { name: 'automem-stg', endpoint: 'https://automem-stg.example' },
];

describe('answers typed at a prompt', () => {
  it.each([
    'https://user:fake-secret@host.example',
    'https://host.example/?api_key=fake-secret',
    'https://host.example/mcp?api_key=fake-secret',
    'https://host.example/#fake-secret',
  ])('asks again for %s without repeating it', (url) => {
    const answer = validateEndpointAnswer(url);
    expect(answer).toContain('must not contain credentials, a query or a fragment');
    expect(answer).not.toContain('fake-secret');
  });

  it('asks again for a key that cannot be sent, without repeating it', () => {
    const answer = validateApiKeyAnswer('fake-secret\nrest');
    expect(answer).toContain('contains a line break');
    expect(answer).not.toContain('fake-secret');
  });

  it('accepts usable answers, and a blank key', () => {
    expect(validateEndpointAnswer(' https://host.example/ ')).toBe(true);
    expect(validateApiKeyAnswer('fake-key')).toBe(true);
    expect(validateApiKeyAnswer('')).toBe(true);
  });
});

describe('parsePodChoice', () => {
  it('maps the deploy sentinel to a fresh-deploy intent', () => {
    expect(parsePodChoice('deploy', deployments)).toEqual({ kind: 'deploy' });
  });

  it('maps a reuse choice to the matching deployment', () => {
    expect(parsePodChoice('reuse:automem-stg', deployments)).toEqual({
      kind: 'reuse',
      deployment: deployments[1],
    });
  });

  it('falls back to deploy when the reuse target is unknown', () => {
    expect(parsePodChoice('reuse:ghost', deployments)).toEqual({ kind: 'deploy' });
  });
});

// The CLI-presence front-half: detect `railway`, offer to install it, or fall back.
// Everything is injected (is-present check, installer, consent) so no real system,
// prompt, or network is touched — mirrors railway.test.ts's RailwayCommandRunner fakes.
const okInstall = { code: 0, stdout: '', stderr: '' };

beforeEach(() => {
  Object.values(promptMocks).forEach((mock) => mock.mockClear());
});

describe('ensureRailwayCli', () => {
  it('reports present without prompting or installing when the CLI is on PATH', async () => {
    let installs = 0;
    let confirms = 0;
    const res = await ensureRailwayCli({
      interactive: true,
      isCliPresent: () => true,
      installCli: () => {
        installs += 1;
        return okInstall;
      },
      confirmInstall: async () => {
        confirms += 1;
        return true;
      },
      log: () => {},
    });
    expect(res).toEqual({ ok: true, via: 'present' });
    expect(installs).toBe(0);
    expect(confirms).toBe(0);
  });

  it('installs after consent when the CLI is absent, then reports installed', async () => {
    let installs = 0;
    let present = false; // absent until the install runs
    const res = await ensureRailwayCli({
      interactive: true,
      isCliPresent: () => present,
      installCli: () => {
        installs += 1;
        present = true;
        return okInstall;
      },
      confirmInstall: async () => true,
      log: () => {},
    });
    expect(res).toEqual({ ok: true, via: 'installed' });
    expect(installs).toBe(1);
  });

  it('does not install when the user declines the offer', async () => {
    let installs = 0;
    const res = await ensureRailwayCli({
      interactive: true,
      isCliPresent: () => false,
      installCli: () => {
        installs += 1;
        return okInstall;
      },
      confirmInstall: async () => false,
      log: () => {},
    });
    expect(res).toEqual({ ok: false, reason: 'declined' });
    expect(installs).toBe(0);
  });

  it('reports install-failed on a non-zero install exit', async () => {
    const res = await ensureRailwayCli({
      interactive: true,
      isCliPresent: () => false,
      installCli: () => ({ code: 1, stdout: '', stderr: 'EACCES: permission denied' }),
      confirmInstall: async () => true,
      log: () => {},
    });
    expect(res).toEqual({ ok: false, reason: 'install-failed' });
  });

  it('reports install-failed when the installer throws (e.g. npm missing)', async () => {
    const res = await ensureRailwayCli({
      interactive: true,
      isCliPresent: () => false,
      installCli: () => {
        throw new Error('spawn npm ENOENT');
      },
      confirmInstall: async () => true,
      log: () => {},
    });
    expect(res).toEqual({ ok: false, reason: 'install-failed' });
  });

  it('skips the install offer entirely when non-interactive (no prompt, no install)', async () => {
    let confirms = 0;
    let installs = 0;
    const res = await ensureRailwayCli({
      interactive: false,
      isCliPresent: () => false,
      installCli: () => {
        installs += 1;
        return okInstall;
      },
      confirmInstall: async () => {
        confirms += 1;
        return true;
      },
      log: () => {},
    });
    expect(res).toEqual({ ok: false, reason: 'non-interactive' });
    expect(confirms).toBe(0);
    expect(installs).toBe(0);
  });

  it('reports install-failed when install exits 0 but the CLI is still not on PATH', async () => {
    const res = await ensureRailwayCli({
      interactive: true,
      isCliPresent: () => false, // never flips to present
      installCli: () => okInstall, // exit 0, but PATH unchanged
      confirmInstall: async () => true,
      log: () => {},
    });
    expect(res).toEqual({ ok: false, reason: 'install-failed' });
  });
});

describe('provisionViaRailway routing', () => {
  function fakeProvider(
    creds = { endpoint: 'https://fake.example', apiKey: 'fake-key' },
    billing: CloudProvider['billing'] = { mode: 'free', planLabel: 'Free plan' }
  ): CloudProvider {
    return {
      id: 'fake',
      label: 'Fake',
      billing,
      async authorize() {
        return { token: 'tok' };
      },
      async listDeployments() {
        return [];
      },
      async deploy() {
        return { name: 'automem', status: 'DEPLOYED' };
      },
      async waitUntilReady(_session, deployment) {
        return deployment;
      },
      async fetchCredentials() {
        return creds;
      },
    };
  }

  it('flows into the guided provider path when the CLI is present', async () => {
    const result = await provisionViaRailway({
      interactive: true,
      provider: fakeProvider(),
      isCliPresent: () => true,
      log: () => {},
    });
    expect(result).toEqual({ endpoint: 'https://fake.example', apiKey: 'fake-key' });
  });

  it('hands on the address of the MCP bridge that came with the deployment', async () => {
    const creds = {
      endpoint: 'https://fake.example',
      apiKey: 'fake-key',
      mcpUrl: 'https://bridge.example/mcp',
    };
    const result = await provisionViaRailway({
      interactive: true,
      provider: fakeProvider(creds),
      isCliPresent: () => true,
      log: () => {},
    });
    expect(result).toEqual(creds);
  });

  it('does not touch the provider when the CLI is absent and non-interactive', async () => {
    let authorized = 0;
    const provider = fakeProvider();
    const guarded: CloudProvider = {
      ...provider,
      async authorize() {
        authorized += 1;
        return { token: 'tok' };
      },
    };
    // No CLI + no TTY: ensureRailwayCli must gate before the provider runs.
    await expect(
      provisionViaRailway({
        interactive: false,
        provider: guarded,
        isCliPresent: () => false,
        log: () => {},
      })
    ).rejects.toThrow(/railway cli/i);
    expect(authorized).toBe(0);
  });

  it('auto-confirms provider billing in non-interactive mode only when explicitly allowed', async () => {
    const result = await provisionViaRailway({
      interactive: false,
      autoConfirm: true,
      provider: fakeProvider(
        { endpoint: 'https://rw.example', apiKey: 'rw-key' },
        { mode: 'deferred', planLabel: 'Railway usage-based', priceLabel: '~$1-5/mo' }
      ),
      isCliPresent: () => true,
      log: () => {},
    });

    expect(result).toEqual({ endpoint: 'https://rw.example', apiKey: 'rw-key' });
    expect(promptMocks.promptConfirm).not.toHaveBeenCalled();
  });
});

describe('provisionViaInstaPodsLink routing', () => {
  it('rejects non-interactive setup before opening a prompt or browser', async () => {
    let opened = 0;

    await expect(
      provisionViaInstaPodsLink({
        interactive: false,
        log: () => {},
        openUrl: () => {
          opened += 1;
        },
      })
    ).rejects.toThrow(/requires a TTY/i);

    expect(opened).toBe(0);
    expect(promptMocks.promptSelect).not.toHaveBeenCalled();
    expect(promptMocks.promptText).not.toHaveBeenCalled();
    expect(promptMocks.promptPassword).not.toHaveBeenCalled();
  });

  // The billing gate: cost + card disclosure must come BEFORE the browser opens
  // (parity with Railway's billingConfirmMessage), and declining it must fall
  // back to the paste path without ever opening the signup page.
  it('confirms billing before opening the InstaPods signup page', async () => {
    promptMocks.promptSelect.mockResolvedValueOnce('open' as never);
    promptMocks.promptConfirm.mockResolvedValueOnce(true as never);
    promptMocks.promptText.mockResolvedValueOnce('https://pod.example' as never);
    promptMocks.promptPassword.mockResolvedValueOnce('tok' as never);
    let opened = 0;

    const result = await provisionViaInstaPodsLink({
      interactive: true,
      log: () => {},
      openUrl: async () => {
        opened += 1;
      },
    });

    expect(promptMocks.promptConfirm).toHaveBeenCalledTimes(1);
    const confirmArg = (promptMocks.promptConfirm.mock.calls[0] as unknown[])[0] as {
      message: string;
    };
    expect(confirmArg.message).toContain('$15/mo');
    expect(opened).toBe(1);
    expect(result.endpoint).toBe('https://pod.example');
  });

  it('declining the billing confirm skips the browser and falls back to paste', async () => {
    promptMocks.promptSelect.mockResolvedValueOnce('open' as never);
    promptMocks.promptConfirm.mockResolvedValueOnce(false as never);
    promptMocks.promptText.mockResolvedValueOnce('https://pod.example' as never);
    promptMocks.promptPassword.mockResolvedValueOnce('' as never);
    let opened = 0;

    const result = await provisionViaInstaPodsLink({
      interactive: true,
      log: () => {},
      openUrl: async () => {
        opened += 1;
      },
    });

    expect(opened).toBe(0);
    expect(result.endpoint).toBe('https://pod.example');
  });

  it('the paste branch never shows the billing confirm', async () => {
    promptMocks.promptSelect.mockResolvedValueOnce('paste' as never);
    promptMocks.promptText.mockResolvedValueOnce('https://pod.example' as never);
    promptMocks.promptPassword.mockResolvedValueOnce('tok' as never);
    let opened = 0;

    await provisionViaInstaPodsLink({
      interactive: true,
      log: () => {},
      openUrl: async () => {
        opened += 1;
      },
    });

    expect(promptMocks.promptConfirm).not.toHaveBeenCalled();
    expect(opened).toBe(0);
  });
});
