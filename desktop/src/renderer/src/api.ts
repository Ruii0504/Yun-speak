import type { QingshuoApi } from "../../preload/index";

declare global {
  interface Window {
    qingshuo: QingshuoApi;
  }
}

export const api = window.qingshuo;
export type { InitPayload, MicDevice } from "../../preload/index";
