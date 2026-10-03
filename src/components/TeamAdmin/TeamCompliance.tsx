import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { generateSoc2EvidencePackage } from '../../lib/tauri';

export function TeamCompliance() {
  const [exporting, setExporting] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const handleExport = async (type: 'gdpr' | 'hipaa' | 'residency' | 'soc2') => {
    setExporting(type);
    setResult(null);
    try {
      if (type === 'soc2') {
        const now = new Date();
        const start = new Date(now.getFullYear(), now.getMonth() - 1, 1).toISOString().split('T')[0];
        const end = new Date(now.getFullYear(), now.getMonth(), 0).toISOString().split('T')[0];
        const pkg = await generateSoc2EvidencePackage(start, end);
        const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `soc2-evidence-${start}-to-${end}.json`;
        a.click();
        URL.revokeObjectURL(url);
        setResult(`SOC 2 evidence package downloaded (${pkg.artifacts.length} artifacts, sha256: ${pkg.sha256.slice(0, 16)}…).`);
      } else {
        const cmd = type === 'gdpr' ? 'generate_gdpr_report' : type === 'hipaa' ? 'generate_hipaa_report' : 'generate_data_residency_report';
        const data = await invoke<number[]>(cmd);
        const blob = new Blob([new Uint8Array(data)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${type}-report-${new Date().toISOString().split('T')[0]}.json`;
        a.click();
        URL.revokeObjectURL(url);
        setResult(`${type.toUpperCase()} report downloaded.`);
      }
    } catch (e) {
      setResult(`Export failed: ${e}`);
    } finally {
      setExporting(null);
    }
  };

  const reports = [
    { id: 'gdpr' as const, title: 'GDPR Data Export', desc: 'Complete export of all user data for GDPR compliance (Article 20).', req: 'EU data protection' },
    { id: 'hipaa' as const, title: 'HIPAA Audit Report', desc: 'Detailed audit trail of all user actions and data access (45 CFR §164.312).', req: 'Healthcare compliance' },
    { id: 'residency' as const, title: 'Data Residency Report', desc: 'Confirms no data left your network. Lists all external calls.', req: 'Data sovereignty' },
    { id: 'soc2' as const, title: 'SOC 2 Evidence Package', desc: 'Tamper-evident package of audit logs, access controls, data residency, and team policy snapshots.', req: 'SOC 2 Type II' },
  ];

  return (
    <>
      <div>
        <h2 className="font-display text-2xl tracking-display text-[#d6dfe9]">Compliance &amp; Audit</h2>
        <p className="text-sm text-[#8d9cac] mt-1">Generate compliance reports for regulated environments.</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {reports.map(r => (
          <div key={r.id} className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6 flex flex-col">
            <h3 className="text-sm font-medium text-[#d6dfe9] mb-1">{r.title}</h3>
            <p className="text-xs text-[#627181] flex-1">{r.desc}</p>
            <p className="text-[10px] text-[#627181] mt-2 italic">{r.req}</p>
            <button onClick={() => handleExport(r.id)} disabled={exporting === r.id}
              className="mt-4 w-full px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors disabled:opacity-50">
              {exporting === r.id ? 'Generating...' : r.id === 'soc2' ? 'Export Evidence' : 'Export'}
            </button>
          </div>
        ))}
      </div>

      {result && (
        <div className="bg-emerald-900/10 border border-emerald-800/30 rounded-xl p-4">
          <p className="text-xs text-emerald-400">{result}</p>
        </div>
      )}
    </>
  );
}
