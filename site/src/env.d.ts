/// <reference types="vite/client" />

declare const __APP_VERSION__: string;
declare const __REPO_URL__: string;

interface NavigatorUAData {
  platform?: string;
}
interface Navigator {
  userAgentData?: NavigatorUAData;
}
