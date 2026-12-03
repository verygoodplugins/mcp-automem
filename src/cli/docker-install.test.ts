import { describe, expect, it } from 'vitest';
import {
  COLIMA_INSTALL_COMMAND,
  describeDockerInstall,
  dockerPermissionHint,
  planDockerInstall,
} from './docker-install.js';

const has =
  (...commands: string[]) =>
  (command: string) =>
    commands.includes(command);

describe('planDockerInstall', () => {
  it('uses Homebrew on macOS and suggests Colima as a lightweight alternative alongside Docker Desktop', () => {
    const plan = planDockerInstall('darwin', has('brew'));
    expect(plan).toMatchObject({
      command: 'brew',
      args: ['install', '--cask', 'docker-desktop'],
    });
    expect(plan?.alternatives).toHaveLength(1);
    expect(plan?.alternatives?.[0].label).toMatch(/Colima/i);
    expect(describeDockerInstall(plan!.alternatives![0])).toBe(COLIMA_INSTALL_COMMAND);
    expect(describeDockerInstall(plan!.alternatives![0])).toBe(
      'brew install colima docker docker-compose && colima start --cpu 2 --memory 4'
    );
  });

  it('uses winget on Windows and the official script on Linux', () => {
    expect(planDockerInstall('win32', has('winget'))?.args).toContain('Docker.DockerDesktop');
    expect(describeDockerInstall(planDockerInstall('linux', has('curl'))!)).toBe(
      "sh -c 'curl -fsSL https://get.docker.com | sh'"
    );
  });

  it('returns nothing when there is no safe automatic route', () => {
    expect(planDockerInstall('darwin', has())).toBeUndefined();
    expect(planDockerInstall('win32', has())).toBeUndefined();
    expect(planDockerInstall('linux', has())).toBeUndefined();
    expect(planDockerInstall('freebsd', has('brew', 'curl'))).toBeUndefined();
  });
});

describe('dockerPermissionHint', () => {
  it('tells a Linux user how to get socket access without running anything for them', () => {
    const hint = dockerPermissionHint('linux');
    expect(hint).toContain('sudo usermod -aG docker "$USER"');
    expect(hint).toContain('sign out and back in');
    expect(hint).toContain('docs.docker.com/engine/install/linux-postinstall');
  });

  it('stays generic where there is no docker group', () => {
    expect(dockerPermissionHint('darwin')).not.toContain('usermod');
  });
});
