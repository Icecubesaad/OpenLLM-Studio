import { useEffect, useMemo, useRef, useState } from 'react';
import { useHardwareInfo } from '../hooks/useHardwareInfo';
import { downloadHfModel, getHfModelFiles, getModelRecommendations, listenToDownloadProgress, listenToWizardStatus } from '../lib/tauri';
import type { DownloadProgress } from '../lib/tauri';
import type { HfModelFile } from '../lib/types';
import { memoryBudget } from '../lib/machineFit';
import { useAppStore } from '../store/appStore';
import { LoadingSpinner } from './LoadingSpinner';

interface ModelRecommendation {
  model_id: string;
  model_name: string;
  repo_id: string;
  filename: string;
  quantization?: string | null;
  suitability_score: number;
  estimated_memory_gb: number;
  estimated_tokens_per_sec: number;
  quality_rating: number;
  description: string;
}

interface ModelWizardProps {
  onClose?: () => void;
}

function StatRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between items-center gap-4 py-2">
      <span className="text-xs text-ink-faint">{label}</span>
      <span className="text-xs text-ink-soft text-right font-mono">{value}</span>
    </div>
  );
}

export function ModelWizard({ onClose }: ModelWizardProps) {
  const [step, setStep] = useState(1);
  const [useCase, setUseCase] = useState<'coding' | 'chat' | 'agents'>('chat');
  const [recommendations, setRecommendations] = useState<ModelRecommendation[]>([]);
  const [selectedModel, setSelectedModel] = useState<ModelRecommendation | null>(null);
  const [availableFiles, setAvailableFiles] = useState<HfModelFile[]>([]);
  const [selectedFile, setSelectedFile] = useState<HfModelFile | null>(null);
  const [loadingRecs, setLoadingRecs] = useState(false);
  const [recError, setRecError] = useState<string | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null);
  const [activeDownloadModelName, setActiveDownloadModelName] = useState<string | null>(null);
  const [wizardStage, setWizardStage] = useState<string | null>(null);
  const { hardwareInfo, isDetecting, redetect } = useHardwareInfo();
  const { hfToken } = useAppStore();
  const addToast = useAppStore((s) => s.addToast);
  const recommendationRequestRef = useRef(0);
  const filesRequestRef = useRef(0);
  const lastAutoFetchKeyRef = useRef<string | null>(null);

  const useCaseDescriptions = {
    coding: 'Code generation and technical tasks',
    chat: 'Everyday chat and questions',
    agents: 'Tool use and autonomous tasks',
  };

  // Fit warnings must use the same memory budget as the rest of the app: a
  // machine with VRAM can hold a model far larger than its free system RAM.
  const availableMemory = useMemo(
    () => hardwareInfo ? memoryBudget(hardwareInfo).gb : 8,
    [hardwareInfo],
  );

  const recommendedFilename = useMemo(() => {
    if (!selectedModel || availableFiles.length === 0) return null;
    return (
      availableFiles.find((file) => file.filename === selectedModel.filename)?.filename
      || availableFiles.find((file) => file.quantization === selectedModel.quantization)?.filename
      || availableFiles[0]?.filename
      || null
    );
  }, [availableFiles, selectedModel]);

  useEffect(() => {
    const autoFetchKey = step === 3 && hardwareInfo
      ? `${useCase}:${hardwareInfo.ram_gb}:${hardwareInfo.vram_gb}`
      : null;
    if (step === 3 && hardwareInfo && recommendations.length === 0 && !loadingRecs && autoFetchKey && lastAutoFetchKeyRef.current !== autoFetchKey) {
      lastAutoFetchKeyRef.current = autoFetchKey;
      void fetchRecommendations();
    }
  }, [step, hardwareInfo, recommendations.length, loadingRecs, useCase]);

  useEffect(() => {
    if (step !== 4 || !selectedModel) return;
    const requestId = ++filesRequestRef.current;
    setLoadingFiles(true);
    setFilesError(null);
    setWizardStage('Looking for models on Hugging Face…');
    void (async () => {
      try {
        const files = await getHfModelFiles(selectedModel.repo_id, hfToken || undefined);
        if (requestId !== filesRequestRef.current) return;
        setAvailableFiles(files);
        const preferredFile = files.find((file) => file.filename === selectedModel.filename)
          || files.find((file) => file.quantization === selectedModel.quantization)
          || files[0]
          || null;
        setSelectedFile((current) => {
          if (current) {
            const persisted = files.find((file) => file.filename === current.filename);
            if (persisted) return persisted;
          }
          return preferredFile;
        });
      } catch (error) {
        if (requestId !== filesRequestRef.current) return;
        setAvailableFiles([]);
        setSelectedFile(null);
        setFilesError(String(error));
      } finally {
        if (requestId === filesRequestRef.current) {
          setLoadingFiles(false);
          setWizardStage(null);
        }
      }
    })();
  }, [step, selectedModel, hfToken]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    listenToDownloadProgress((progress) => setDownloadProgress(progress))
      .then((fn) => {
        // The listener promise can resolve after unmount; detach immediately.
        if (cancelled) { fn(); return; }
        unlisten = fn;
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    listenToWizardStatus((status) => setWizardStage(status))
      .then((fn) => {
        if (cancelled) { fn(); return; }
        unlisten = fn;
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!downloading || !activeDownloadModelName || !downloadProgress) return;
    if (downloadProgress.model_name !== activeDownloadModelName) return;
    if (downloadProgress.status === 'success') {
      setWizardStage(null);
      setDownloading(false);
      setActiveDownloadModelName(null);
      addToast('Your model is ready. Find it in My Library or start a chat.', 'success');
      // Close only AFTER success — the wizard stays up during the whole
      // download so the step-5 progress UI is actually visible.
      onClose?.();
      return;
    }
    if (downloadProgress.status.startsWith('Error:')) {
      setWizardStage(null);
      setDownloading(false);
      setActiveDownloadModelName(null);
      addToast(`Download did not finish: ${downloadProgress.status.replace(/^Error:\s*/, '')}. Try again when ready.`, 'error');
    }
  }, [activeDownloadModelName, downloadProgress, downloading, addToast, onClose]);

  const fetchRecommendations = async () => {
    if (!hardwareInfo) return;
    const requestId = ++recommendationRequestRef.current;
    const state = useAppStore.getState();
    const orKey = state.openRouterApiKey || state.recommendationApiKey;
    const clKey = state.claudeApiKey;
    const oaKey = state.openAiApiKey;
    const preferredProvider = state.wizardProvider;

    const providerCandidates = [
      { provider: preferredProvider, apiKey: preferredProvider === 'openrouter' ? orKey : preferredProvider === 'claude' ? clKey : oaKey },
      { provider: 'openrouter' as const, apiKey: orKey },
      { provider: 'claude' as const, apiKey: clKey },
      { provider: 'openai' as const, apiKey: oaKey },
    ];

    const activeProvider = providerCandidates.find((candidate) => candidate.apiKey);
    const selectedProviderModel = activeProvider
      ? (activeProvider.provider === 'openrouter' ? state.openRouterModel
        : activeProvider.provider === 'claude' ? state.claudeModel
        : state.openAiModel)
      : undefined;

    setLoadingRecs(true);
    setRecError(null);
    setWizardStage('Getting AI recommendation…');

    let lastError: unknown = null;
    try {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          if (attempt > 1) setWizardStage(`Retrying AI recommendation… (attempt ${attempt}/2)`);
          const recs = await getModelRecommendations(
            hardwareInfo.ram_gb, hardwareInfo.vram_gb,
            hardwareInfo.usable_ram_gb, hardwareInfo.usable_vram_gb,
            useCase,
            activeProvider?.apiKey || undefined,
            activeProvider?.provider || 'openrouter',
            selectedProviderModel,
            hfToken || undefined,
          ) as ModelRecommendation[];

          if (requestId !== recommendationRequestRef.current) return;

          setRecommendations(recs);
          setSelectedModel((current) => {
            if (current) {
              return recs.find((rec) => rec.repo_id === current.repo_id && rec.filename === current.filename)
                || recs.find((rec) => rec.model_id === current.model_id)
                || recs[0] || null;
            }
            return recs[0] || null;
          });
          return;
        } catch (error) {
          lastError = error;
          if (attempt < 2) await delay(450 * attempt);
        }
      }
      if (requestId !== recommendationRequestRef.current) return;
      setRecError(String(lastError));
      setRecommendations([]);
      setSelectedModel(null);
    } finally {
      if (requestId === recommendationRequestRef.current) {
        setLoadingRecs(false);
        setWizardStage(null);
      }
    }
  };

  const handleDownload = async () => {
    if (!selectedModel || !selectedFile) return;
    const modelName = deriveModelName(selectedModel.repo_id, selectedFile.filename);
    setDownloading(true);
    setDownloadProgress(null);
    setActiveDownloadModelName(modelName);
    setWizardStage(`Starting ${selectedFile.quantization || 'selected'} download…`);
    // NOTE: do NOT close the wizard here. Previously onClose?.() unmounted this
    // component immediately, making the entire step-5 progress UI (progress
    // bar, status text, success/error alerts below) unreachable dead code.
    // The wizard now stays open and renders live download progress; the user
    // can still dismiss it with the header close button; the backend download keeps
    // running either way.
    try {
      await downloadHfModel(selectedModel.repo_id, selectedFile.filename, modelName, hfToken || undefined);
    } catch (error) {
      setWizardStage(null);
      setDownloading(false);
      setActiveDownloadModelName(null);
      const errorMsg = String(error);
      if (errorMsg.includes('TLS handshake timeout') || errorMsg.includes('timeout')) {
        addToast('The connection dropped. Try again and the download picks up where it stopped.', 'error');
      } else {
        addToast(`Download did not start: ${errorMsg}. Check your connection and try again.`, 'error');
      }
    }
  };

  const stepLabels = ['Hardware', 'Use case', 'Model', 'File', 'Download'];

  return (
    <div className="space-y-8">
      {/* Stepper */}
      <div className="flex items-center gap-2">
        {[1, 2, 3, 4, 5].map((s) => (
          <div key={s} className="flex items-center flex-1 last:flex-none">
            <div className="flex flex-col items-start gap-1.5">
              <div className={`w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-mono transition-all ${
                step > s ? 'bg-canvas-elevated text-ink'
                : step === s ? 'bg-coral text-ink'
                : 'bg-canvas-elevated text-ink-faint'
              }`}>
                {step > s ? (
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                ) : s}
              </div>
              <span className={`text-[12px] font-medium ${step >= s ? 'text-ink-muted' : 'text-ink-dim'}`}>
                {stepLabels[s - 1]}
              </span>
            </div>
            {s < 5 && (
              <div className={`flex-1 h-px mx-3 mb-5 transition-colors ${step > s ? 'bg-ink-soft' : 'bg-canvas-elevated'}`} />
            )}
          </div>
        ))}
      </div>

      {/* Step 1: Hardware Scan */}
      {step === 1 && (
        <div className="space-y-5">
          <div>
            <h3 className="font-display text-xl tracking-display text-ink-soft">Hardware</h3>
            <p className="text-[13px] text-ink-muted mt-1">What this computer can run.</p>
          </div>

          {isDetecting ? (
            <div className="bg-canvas-surface rounded-xl border border-canvas-hairline p-8 flex flex-col items-center">
              <LoadingSpinner size="lg" color="coral" />
              <p className="text-[13px] text-ink-muted mt-4">Detecting hardware…</p>
            </div>
          ) : hardwareInfo ? (
            <div>
              <p role="status" className="mb-3 flex items-center gap-2 text-[12px] text-ink">
                <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
                Hardware detected
              </p>
              <div className="border-y border-canvas-hairline divide-y divide-canvas-hairline px-5">
                <StatRow label="GPU" value={hardwareInfo.gpu_name} />
                <StatRow label="VRAM" value={`${hardwareInfo.vram_gb.toFixed(1)} GB`} />
                <StatRow label="System RAM" value={`${hardwareInfo.ram_gb.toFixed(1)} GB`} />
                <StatRow label="CPU cores" value={hardwareInfo.cpu_cores} />
              </div>
            </div>
          ) : (
            <div className="bg-canvas-surface rounded-xl border border-coral-tint p-6 text-center">
              <p className="text-sm text-coral mb-3">Failed to detect hardware</p>
              <button onClick={redetect} disabled={isDetecting} className="px-4 py-2 bg-coral hover:bg-coral-strong text-ink rounded-lg text-xs font-medium transition-colors disabled:opacity-40">
                Retry detection
              </button>
            </div>
          )}

          <div className="flex justify-end">
            <button
              onClick={() => setStep(2)}
              disabled={!hardwareInfo || isDetecting}
              className="px-5 py-2.5 bg-coral hover:bg-coral-strong text-ink rounded-lg text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Step 2: Use case */}
      {step === 2 && (
        <div className="space-y-5">
          <div>
            <h3 className="font-display text-xl tracking-display text-ink-soft">Use case</h3>
            <p className="text-[13px] text-ink-muted mt-1">What will this model do?</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {(['coding', 'chat', 'agents'] as const).map((uc) => {
              const active = useCase === uc;
              return (
                <button
                  key={uc}
                  onClick={() => setUseCase(uc)}
                  className={`text-left p-5 rounded-xl border transition-all ${
                    active
                      ? 'bg-canvas-elevated border-coral'
                      : 'bg-canvas-surface border-canvas-hairline hover:border-canvas-hairline-strong hover:bg-canvas-elevated'
                  }`}
                >
                  <div className="text-sm font-medium text-ink-soft capitalize mb-1">{uc}</div>
                  <div className="text-xs text-ink-faint leading-relaxed">{useCaseDescriptions[uc]}</div>
                </button>
              );
            })}
          </div>

          <div className="flex justify-between">
            <button onClick={() => setStep(1)} className="px-5 py-2.5 bg-canvas-elevated hover:bg-canvas-raised border border-canvas-hairline text-ink-soft rounded-lg text-xs font-medium transition-colors">
              Back
            </button>
            <button
              onClick={() => { setRecommendations([]); setSelectedModel(null); setAvailableFiles([]); setSelectedFile(null); setFilesError(null); lastAutoFetchKeyRef.current = null; setStep(3); }}
              className="px-5 py-2.5 bg-coral hover:bg-coral-strong text-ink rounded-lg text-xs font-medium transition-colors"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Step 3: Recommendations */}
      {step === 3 && (
        <div className="space-y-5">
          <div>
            <h3 className="font-display text-xl tracking-display text-ink-soft">Recommended models</h3>
            <p className="text-[13px] text-ink-muted mt-1">Ranked for this computer and use case.</p>
          </div>

          {loadingRecs ? (
            <div className="bg-canvas-surface rounded-xl border border-canvas-hairline p-8 flex flex-col items-center">
              <LoadingSpinner size="lg" color="coral" />
              <p className="text-[13px] text-ink-muted mt-4">{wizardStage || 'Finding models that fit your hardware…'}</p>
            </div>
          ) : recommendations.length > 0 ? (
            <div className="space-y-3">
              {recommendations.map((rec) => {
                const isSelected = rec.repo_id ? selectedModel?.repo_id === rec.repo_id && selectedModel?.filename === rec.filename : selectedModel?.model_id === rec.model_id;
                return (
                  <button
                    key={rec.repo_id ? `${rec.repo_id}:${rec.filename}` : rec.model_id}
                    onClick={() => setSelectedModel(rec)}
                    className={`w-full bg-canvas-surface rounded-xl p-5 border text-left transition-all ${
                      isSelected ? 'border-coral bg-canvas-elevated' : 'border-canvas-hairline hover:border-canvas-hairline-strong hover:bg-canvas-elevated'
                    }`}
                  >
                    <div className="flex justify-between items-start gap-4 mb-2">
                      <div className="min-w-0 flex-1">
                        <h4 className="text-sm font-semibold text-ink-soft truncate">{rec.model_name}</h4>
                        <p className="text-[11px] text-ink-faint font-mono truncate mt-0.5">{rec.repo_id || rec.model_id}</p>
                      </div>
                      <div className="text-right">
                        <div className="text-lg text-coral font-medium tabular-nums">{(rec.suitability_score * 100).toFixed(0)}%</div>
                        <div className="text-[12px] font-medium text-ink-faint">Match</div>
                      </div>
                    </div>
                    <p className="text-xs text-ink-muted mb-3 leading-relaxed">{rec.description}</p>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-faint font-mono">
                      <span className="text-ink-soft">{rec.quantization || 'GGUF'}</span>
                      <span>{rec.estimated_memory_gb.toFixed(1)} GB</span>
                      <span>~{rec.estimated_tokens_per_sec.toFixed(0)} tok/s</span>
                      <span>{(rec.quality_rating * 100).toFixed(0)}% quality</span>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : recError ? (
            <div className="bg-canvas-surface rounded-xl border border-coral-tint p-8 text-center">
              <p className="text-sm text-ink-soft font-medium mb-2">Failed to get recommendations</p>
              <p className="text-xs text-ink-muted font-mono mb-4">{recError}</p>
              <button onClick={() => { lastAutoFetchKeyRef.current = null; void fetchRecommendations(); }} className="px-4 py-2 bg-coral hover:bg-coral-strong text-ink rounded-lg text-xs font-medium transition-colors">
                Retry
              </button>
            </div>
          ) : (
            <div className="bg-canvas-surface rounded-xl border border-canvas-hairline p-8 text-center">
              <p className="text-sm text-ink-soft font-medium mb-2">No recommendations yet</p>
              <p className="text-xs text-ink-muted mb-4">Get suggestions for this computer.</p>
              <button onClick={() => { lastAutoFetchKeyRef.current = null; void fetchRecommendations(); }} className="px-4 py-2 bg-coral hover:bg-coral-strong text-ink rounded-lg text-xs font-medium transition-colors">
                Get recommendations
              </button>
            </div>
          )}

          {recommendations.length > 0 && (
            <p className="text-[12px] leading-relaxed text-ink-muted">
              {recommendations.length} models in scope.{' '}
              {selectedModel
                ? `${selectedModel.estimated_memory_gb.toFixed(1)} GB estimated memory for ${selectedModel.model_name}.`
                : 'Select a model to see its estimated size.'}
            </p>
          )}

          <div className="flex justify-between">
            <button onClick={() => setStep(2)} className="px-5 py-2.5 bg-canvas-elevated hover:bg-canvas-raised border border-canvas-hairline text-ink-soft rounded-lg text-xs font-medium transition-colors">
              Back
            </button>
            <button
              onClick={() => setStep(4)}
              disabled={!selectedModel}
              className="px-5 py-2.5 bg-coral hover:bg-coral-strong text-ink rounded-lg text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Step 4: Quantization */}
      {step === 4 && selectedModel && (
        <div className="space-y-5">
          <div>
            <h3 className="font-display text-xl tracking-display text-ink-soft">Pick a file</h3>
            <p className="text-[13px] text-ink-muted mt-1">GGUF files for {selectedModel.model_name}.</p>
          </div>

          {loadingFiles ? (
            <div className="bg-canvas-surface rounded-xl border border-canvas-hairline p-8 flex flex-col items-center">
              <LoadingSpinner size="lg" color="coral" />
              <p className="text-[13px] text-ink-muted mt-4">{wizardStage || 'Looking for files on Hugging Face…'}</p>
            </div>
          ) : filesError ? (
            <div className="bg-canvas-surface rounded-xl border border-coral-tint p-8 text-center">
              <p className="text-sm text-ink-soft font-medium mb-2">Failed to load quantizations</p>
              <p className="text-xs text-ink-muted font-mono mb-4">{filesError}</p>
              <button onClick={() => setStep(3)} className="px-4 py-2 bg-coral hover:bg-coral-strong text-ink rounded-lg text-xs font-medium transition-colors">
                Pick another model
              </button>
            </div>
          ) : availableFiles.length > 0 ? (
            <div className="space-y-2">
              {availableFiles.map((file) => {
                const isSelected = selectedFile?.filename === file.filename;
                const isRecommended = file.filename === recommendedFilename;
                const fits = file.estimated_ram_gb <= availableMemory;
                return (
                  <button
                    key={file.filename}
                    onClick={() => setSelectedFile(file)}
                    className={`w-full p-4 rounded-xl border text-left transition-all ${
                      isSelected ? 'bg-canvas-elevated border-coral' : 'bg-canvas-surface border-canvas-hairline hover:border-canvas-hairline-strong hover:bg-canvas-elevated'
                    }`}
                  >
                    <div className="flex justify-between items-start gap-3 mb-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap mb-1">
                          <span className="text-sm font-medium text-ink-soft font-mono">{file.quantization || 'Unknown'}</span>
                          {isRecommended && <span className="px-2 py-0.5 rounded-full bg-[rgba(184, 184, 184,0.12)] text-signal text-[10px] font-medium">Recommended</span>}
                          {!fits && <span className="px-2 py-0.5 rounded-full bg-coral-tint text-coral text-[10px] font-medium">May not fit</span>}
                        </div>
                        <p className="text-[11px] text-ink-faint font-mono break-all">{file.filename}</p>
                      </div>
                      <div className="text-right flex-shrink-0">
                        <div className="text-sm text-ink-soft font-mono">{formatFileSizeGb(file.size)}</div>
                        <div className="text-[12px] font-medium text-ink-faint">{getQuantQualityLabel(file.quantization)}</div>
                      </div>
                    </div>
                    <p className="text-[11px] text-ink-faint font-mono">Estimated RAM: {file.estimated_ram_gb.toFixed(1)} GB</p>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="bg-canvas-surface rounded-xl border border-canvas-hairline p-8 text-center">
              <p className="text-sm text-ink-soft font-medium mb-2">No GGUF files found</p>
              <p className="text-xs text-ink-muted">This repo has no downloadable GGUF files.</p>
            </div>
          )}

          <div className="flex justify-between">
            <button onClick={() => setStep(3)} className="px-5 py-2.5 bg-canvas-elevated hover:bg-canvas-raised border border-canvas-hairline text-ink-soft rounded-lg text-xs font-medium transition-colors">
              Back
            </button>
            <button
              onClick={() => setStep(5)}
              disabled={!selectedFile || loadingFiles}
              className="px-5 py-2.5 bg-coral hover:bg-coral-strong text-ink rounded-lg text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Step 5: Download */}
      {step === 5 && selectedModel && selectedFile && (
        <div className="space-y-5">
          <div>
            <h3 className="font-display text-xl tracking-display text-ink-soft">Download</h3>
            <p className="text-[13px] text-ink-muted mt-1">Ready to download the file you picked.</p>
          </div>

          <div className="min-w-0">
            <h4 className="text-[13px] font-medium text-ink">Selected configuration</h4>
            <div className="mt-3 divide-y divide-canvas-hairline border-y border-canvas-hairline">
              <StatRow label="Model" value={selectedModel.model_name} />
              <StatRow label="Repository" value={selectedModel.repo_id} />
              <StatRow label="Quantization" value={selectedFile.quantization || 'Unknown'} />
              <StatRow label="File size" value={formatFileSizeGb(selectedFile.size)} />
              <StatRow label="Estimated RAM" value={`${selectedFile.estimated_ram_gb.toFixed(1)} GB`} />
              <StatRow label="Preferred file" value={selectedModel.quantization || 'None'} />
              <StatRow label="Selected file" value={selectedFile.filename} />
            </div>

            {downloading && downloadProgress && (
              <div className="mt-4 space-y-2 border-b border-canvas-hairline pb-4">
                <div className="flex justify-between text-xs">
                  <span className={downloadProgress.status.startsWith('Error:') ? 'text-coral' : 'text-ink-muted'}>
                    {downloadProgress.status}
                  </span>
                  {downloadProgress.completed && downloadProgress.total && (
                    <span className="text-ink-soft font-mono">
                      {((downloadProgress.completed / downloadProgress.total) * 100).toFixed(0)}%
                    </span>
                  )}
                </div>
                <div className="w-full bg-canvas-elevated rounded-full h-1.5">
                  <div
                    className={`h-1.5 rounded-full transition-all ${downloadProgress.status.startsWith('Error:') ? 'bg-coral' : 'bg-coral'}`}
                    style={{
                      width: downloadProgress.completed && downloadProgress.total
                        ? `${(downloadProgress.completed / downloadProgress.total) * 100}%` : '0%',
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="flex justify-between">
            <button onClick={() => setStep(4)} disabled={downloading} className="px-5 py-2.5 bg-canvas-elevated hover:bg-canvas-raised border border-canvas-hairline text-ink-soft rounded-lg text-xs font-medium transition-colors disabled:opacity-40">
              Back
            </button>
            <button onClick={handleDownload} disabled={downloading} className="px-5 py-2.5 bg-coral hover:bg-coral-strong text-ink rounded-lg text-xs font-medium transition-colors disabled:opacity-40">
              {downloading ? 'Downloading…' : 'Download model'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function deriveModelName(repoId: string, filename: string): string {
  const baseName = repoId.split('/').pop() || repoId;
  const quantization = filename.match(/Q\d+_K_[MSL]|Q\d+_\d+|Q\d+|F\d+/i)?.[0] || '';
  return `${baseName}-${quantization}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
}

function formatFileSizeGb(size: number): string {
  return `${(size / 1_073_741_824).toFixed(1)} GB`;
}

function getQuantQualityLabel(quantization: string | null | undefined): string {
  switch (quantization) {
    case 'F16':
    case 'F32': return 'Best quality';
    case 'Q8_0': return 'Excellent';
    case 'Q6_K': return 'High quality';
    case 'Q5_K_M':
    case 'Q5_K_S': return 'Very good';
    case 'Q4_K_M':
    case 'Q4_K_S': return 'Balanced';
    case 'Q3_K_L':
    case 'Q3_K_M':
    case 'Q3_K_S': return 'Smaller & faster';
    case 'Q2_K': return 'Lowest size';
    default: return 'GGUF file';
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}
