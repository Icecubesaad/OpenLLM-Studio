import { useAppStore } from '../store/appStore';

export function PrioritySupportBadge() {
  const { licenseTier } = useAppStore();

  if (licenseTier !== 'pro') return null;

  // The license key is passed as a URL parameter so the support form knows the user is Pro.
  // This is a simple frontend-only integration — no backend required.
  const supportUrl = `https://github.com/Icecubesaad/OpenLLM-Studio/issues/new?labels=priority-support&title=[Pro Support] ...`;

  return (
    <a
      href={supportUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-300 bg-blue-900/20 border border-blue-800/40 rounded-full hover:bg-blue-900/30 transition-colors"
    >
      <span className="w-1.5 h-1.5 rounded-full bg-blue-400" />
      Pro Support
    </a>
  );
}
