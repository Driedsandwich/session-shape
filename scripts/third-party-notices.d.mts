export interface ThirdPartyNoticesOptions {
  fileName?: string;
  licenseFiles?: Record<string, string>;
  root?: string;
}

export interface PackageEntry {
  name: string;
  dir: string;
  version: string;
  license: string;
  licenseFile?: string;
  licenseText?: string;
  noticeFile?: string;
  noticeText?: string;
}

export function packageFromId(id: string): { name: string; dir: string } | null;
export function collectPackages(ids: string[]): Map<string, PackageEntry>;
export function renderNotices(entries: Iterable<PackageEntry> | Map<string, PackageEntry>): string;
export default function thirdPartyNotices(options?: ThirdPartyNoticesOptions): Plugin;
import type { Plugin } from 'vite';

