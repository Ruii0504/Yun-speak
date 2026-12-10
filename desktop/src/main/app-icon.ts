// Typed adapter for the standalone helper shared by the packaged and source entries.
import { createRequire } from 'node:module';
import type { NativeImage } from 'electron';
const branding = createRequire(import.meta.url)('../../scripts/app-icon.cjs') as {
  APP_ID: string;
  PRODUCT_NAME: string;
  getAppIcon(): NativeImage;
  getTrayIcon(): NativeImage;
  initializeAppIcon(): void;
};
export const { APP_ID, PRODUCT_NAME, getAppIcon, getTrayIcon, initializeAppIcon } = branding;
