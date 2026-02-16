import { useState, useEffect, useCallback } from 'react';
import { X, Upload, Image as ImageIcon, Trash2, Plus, ChevronDown, ChevronRight, Check, Wifi, WifiOff, Loader2, AlertTriangle, ShieldAlert, ServerCrash, Play, Square, RefreshCw } from 'lucide-react';
import type { AppConfig } from '../types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ipcRenderer = (window as any).require?.('electron')?.ipcRenderer;

interface PreflightResult {
    ok: boolean;
    stage: 'url' | 'health' | 'models' | 'chat_probe';
    category: 'ok' | 'config' | 'network' | 'auth' | 'provider' | 'unknown';
    statusCode?: number;
    errorCode?: string;
    message: string;
    hints: string[];
    normalizedBaseUrl?: string;
    latencyMs?: number;
}

interface ProxyStatus {
    running: boolean;
    pid: number | null;
    port: number;
    healthOk?: boolean;
    lastError: string;
    startMethod: string;
    startedAt: number | null;
}

interface SettingsPageProps {
    isOpen: boolean;
    onClose: () => void;
    onSave: (config: AppConfig) => void;
    initialConfig: AppConfig;
}

const STAGE_LABELS: Record<string, string> = { url: 'URL 校验', health: '服务探活', models: '模型列表', chat_probe: '对话探针' };
const CATEGORY_BADGE: Record<string, { label: string; color: string; icon: React.ReactNode }> = {
    ok: { label: '已连接', color: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20', icon: <Wifi className="w-3 h-3" /> },
    config: { label: '配置错误', color: 'text-amber-400 bg-amber-500/10 border-amber-500/20', icon: <AlertTriangle className="w-3 h-3" /> },
    network: { label: '网络不可达', color: 'text-red-400 bg-red-500/10 border-red-500/20', icon: <WifiOff className="w-3 h-3" /> },
    auth: { label: '认证失败', color: 'text-orange-400 bg-orange-500/10 border-orange-500/20', icon: <ShieldAlert className="w-3 h-3" /> },
    provider: { label: '上游异常', color: 'text-yellow-400 bg-yellow-500/10 border-yellow-500/20', icon: <ServerCrash className="w-3 h-3" /> },
    unknown: { label: '未知错误', color: 'text-zinc-400 bg-zinc-500/10 border-zinc-500/20', icon: <AlertTriangle className="w-3 h-3" /> },
};

const SettingsPage = ({ isOpen, onClose, onSave, initialConfig }: SettingsPageProps) => {
    const [config, setConfig] = useState<AppConfig>(initialConfig);
    const [newModelInput, setNewModelInput] = useState('');
    const [isAddingModel, setIsAddingModel] = useState(false);
    const [requestText, setRequestText] = useState('');
    const [parseStatus, setParseStatus] = useState<{ text: string; ok: boolean } | null>(null);
    const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);

    // Preflight
    const [preflightResult, setPreflightResult] = useState<PreflightResult | null>(null);
    const [preflightLoading, setPreflightLoading] = useState(false);
    const [preflightTime, setPreflightTime] = useState<string | null>(null);

    // Proxy
    const [proxyStatus, setProxyStatus] = useState<ProxyStatus | null>(null);
    const [proxyLoading, setProxyLoading] = useState(false);
    const [proxyAction, setProxyAction] = useState<'starting' | 'stopping' | null>(null);

    useEffect(() => {
        if (isOpen) {
            setConfig(initialConfig);
            setParseStatus(null);
            setRequestText('');
            setIsAddingModel(false);
            setPreflightResult(null);
            setPreflightLoading(false);
            setPreflightTime(null);
            setProxyAction(null);
            // Fetch proxy status on open
            if (ipcRenderer) {
                ipcRenderer.invoke('proxy:status').then((s: ProxyStatus) => setProxyStatus(s)).catch(() => { });
            }
        }
    }, [isOpen, initialConfig]);

    // Listen for proxy status changes
    useEffect(() => {
        if (!ipcRenderer) return;
        const handler = (_: unknown, data: ProxyStatus) => setProxyStatus(data);
        ipcRenderer.on('proxy:statusChanged', handler);
        return () => { ipcRenderer.removeListener('proxy:statusChanged', handler); };
    }, []);

    // ── Proxy Controls ──
    const handleProxyStart = useCallback(async () => {
        if (!ipcRenderer) return;
        setProxyLoading(true);
        setProxyAction('starting');
        try {
            const port = (() => { try { return Number(new URL(config.codexUrl).port) || 1455; } catch { return 1455; } })();
            const r = await ipcRenderer.invoke('proxy:ensureStarted', { port, timeoutMs: 15000 });
            const s = await ipcRenderer.invoke('proxy:status');
            setProxyStatus(s);
            if (!r.ok) {
                setProxyStatus(prev => prev ? { ...prev, lastError: r.error || '启动失败' } : prev);
            }
        } catch (err) {
            setProxyStatus(prev => prev ? { ...prev, lastError: String(err) } : { running: false, pid: null, port: 1455, lastError: String(err), startMethod: '', startedAt: null });
        } finally {
            setProxyLoading(false);
            setProxyAction(null);
        }
    }, [config.codexUrl]);

    const handleProxyStop = useCallback(async () => {
        if (!ipcRenderer) return;
        setProxyLoading(true);
        setProxyAction('stopping');
        try {
            await ipcRenderer.invoke('proxy:stop');
            const s = await ipcRenderer.invoke('proxy:status');
            setProxyStatus(s);
        } catch { /* */ }
        finally { setProxyLoading(false); setProxyAction(null); }
    }, []);

    const handleProxyRefresh = useCallback(async () => {
        if (!ipcRenderer) return;
        setProxyLoading(true);
        try {
            const s = await ipcRenderer.invoke('proxy:status');
            setProxyStatus(s);
        } catch { /* */ }
        finally { setProxyLoading(false); }
    }, []);

    // ── Preflight ──
    const runPreflight = useCallback(async (deepProbe = false) => {
        if (!ipcRenderer) return;
        setPreflightLoading(true);
        setPreflightResult(null);
        const effectiveUrl = config.codexEnabled ? config.codexUrl : config.apiUrl;
        const effectiveKey = config.codexEnabled ? (config.apiKey || 'codex') : config.apiKey;
        try {
            const result: PreflightResult = await ipcRenderer.invoke('llm:preflight', { apiUrl: effectiveUrl, apiKey: effectiveKey, model: config.modelName, deepProbe });
            setPreflightResult(result);
            setPreflightTime(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
        } catch (err) {
            setPreflightResult({ ok: false, stage: 'url', category: 'unknown', message: String(err), hints: ['IPC 调用失败'], latencyMs: 0 });
            setPreflightTime(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
        } finally { setPreflightLoading(false); }
    }, [config]);

    // ── Handlers ──
    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.size > 2 * 1024 * 1024) { alert('图片大小不能超过 2MB'); return; }
        const reader = new FileReader();
        reader.onloadend = () => setConfig(prev => ({ ...prev, backgroundUrl: reader.result as string, backgroundEnabled: true }));
        reader.readAsDataURL(file);
    };

    const handleParse = () => {
        if (!requestText.trim()) return;
        let foundUrl = '', foundModel = '', foundApiKey = '';
        const pythonBaseUrlMatch = requestText.match(/base_url\s*=\s*["']([^"']+)["']/);
        const pythonApiKeyMatch = requestText.match(/api_key\s*=\s*["']([^"']+)["']/);
        const pythonModelMatch = requestText.match(/model\s*=\s*["']([^"']+)["']/);
        const urlFlagMatch = requestText.match(/--url\s+['"]?([^\s'"]+)/);
        const httpUrlMatch = requestText.match(/['"]?(https?:\/\/[^\s'"\\]+)/);
        if (pythonBaseUrlMatch) foundUrl = pythonBaseUrlMatch[1]; else if (urlFlagMatch) foundUrl = urlFlagMatch[1]; else if (httpUrlMatch) foundUrl = httpUrlMatch[1];
        if (pythonApiKeyMatch) foundApiKey = pythonApiKeyMatch[1]; else { const authMatch = requestText.match(/Authorization:\s*Bearer\s+([^\s"']+)/i); if (authMatch) foundApiKey = authMatch[1]; }
        if (pythonModelMatch) foundModel = pythonModelMatch[1]; else { const jsonModelMatch = requestText.match(/"model"\s*:\s*"([^"]+)"/); if (jsonModelMatch) foundModel = jsonModelMatch[1]; }
        if (foundUrl || foundModel || foundApiKey) {
            if (foundUrl) { foundUrl = foundUrl.replace(/\/+$/, ''); if (!foundUrl.endsWith('/v1')) foundUrl += '/v1'; }
            setConfig(prev => {
                const next = { ...prev };
                if (foundUrl) next.apiUrl = foundUrl;
                if (foundApiKey) next.apiKey = foundApiKey;
                if (foundModel) { next.modelName = foundModel; if (!next.savedModels.includes(foundModel)) next.savedModels = [...next.savedModels, foundModel]; }
                return next;
            });
            setParseStatus({ text: '解析配置成功', ok: true });
        } else { setParseStatus({ text: '未找到有效配置信息', ok: false }); }
        setTimeout(() => setParseStatus(null), 2500);
    };

    const handleAddModel = () => {
        const name = newModelInput.trim();
        if (name && !config.savedModels.includes(name)) {
            setConfig(prev => ({ ...prev, savedModels: [...prev.savedModels, name], modelName: name }));
            setNewModelInput(''); setIsAddingModel(false);
        }
    };

    const handleRemoveModel = (e: React.MouseEvent, model: string) => {
        e.stopPropagation();
        setConfig(prev => ({
            ...prev,
            savedModels: prev.savedModels.filter(m => m !== model),
            modelName: prev.modelName === model ? (prev.savedModels[0] === model ? prev.savedModels[1] || '' : prev.savedModels[0]) : prev.modelName
        }));
    };

    if (!isOpen) return null;

    const badge = preflightResult ? CATEGORY_BADGE[preflightResult.category] || CATEGORY_BADGE.unknown : null;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
            <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />

            <div className="relative w-[720px] max-h-[85vh] bg-[#0f0f11] border border-[#27272a] rounded-2xl shadow-2xl shadow-black/50 flex flex-col animate-in zoom-in-95 fade-in duration-200">

                {/* Header */}
                <div className="flex items-center justify-between px-8 py-5 border-b border-[#27272a]/60 flex-shrink-0">
                    <h2 className="text-lg font-semibold text-[#e4e4e7]">⚙️ 设置</h2>
                    <div className="flex items-center gap-3">
                        {badge && <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded-full border ${badge.color}`}>{badge.icon} {badge.label}</span>}
                        <button onClick={onClose} className="p-1.5 hover:bg-[#27272a] rounded-lg text-[#71717a] hover:text-[#e4e4e7] transition-colors"><X className="w-4 h-4" /></button>
                    </div>
                </div>

                {/* Content */}
                <div className="flex-1 overflow-y-auto custom-scrollbar px-8 py-6 space-y-10">

                    {/* ── Startup Behavior ── */}
                    <section className="space-y-4">
                        <h3 className="text-sm font-semibold text-[#e4e4e7]">🚀 启动行为</h3>
                        <div className="flex flex-col gap-2">
                            <label className="flex items-center gap-3 px-3 py-2.5 rounded-lg cursor-pointer hover:bg-[#27272a]/50 transition-colors">
                                <input type="radio" name="startupBehavior" value="dashboard" checked={config.startupBehavior === 'dashboard'}
                                    onChange={() => setConfig(prev => ({ ...prev, startupBehavior: 'dashboard' }))}
                                    className="accent-purple-500" />
                                <div>
                                    <div className="text-sm text-[#e4e4e7]">显示启动页</div>
                                    <div className="text-[11px] text-[#71717a]">每次启动时显示 Dashboard，选择项目后进入</div>
                                </div>
                            </label>
                            <label className="flex items-center gap-3 px-3 py-2.5 rounded-lg cursor-pointer hover:bg-[#27272a]/50 transition-colors">
                                <input type="radio" name="startupBehavior" value="lastProject" checked={config.startupBehavior === 'lastProject'}
                                    onChange={() => setConfig(prev => ({ ...prev, startupBehavior: 'lastProject' }))}
                                    className="accent-purple-500" />
                                <div>
                                    <div className="text-sm text-[#e4e4e7]">加载上次项目</div>
                                    <div className="text-[11px] text-[#71717a]">自动恢复上一次打开的工作区（跳过启动页）</div>
                                </div>
                            </label>
                        </div>
                    </section>

                    {/* ── Execution Mode ── */}
                    <section className="space-y-4">
                        <h3 className="text-sm font-semibold text-[#e4e4e7]">🛡️ 执行模式</h3>
                        <div className="flex flex-col gap-2">
                            {([
                                { value: 'strict' as const, icon: '🔒', title: '严格确认', desc: '每个写操作都需确认，计划必须手动批准。适合生产环境。' },
                                { value: 'semi-auto' as const, icon: '⚖️', title: '半自动', desc: '读/写自动执行，Shell/网络需确认，计划需批准。推荐日常使用。' },
                                { value: 'full-auto' as const, icon: '🚀', title: '全自动', desc: '极致自动，零弹窗。危险命令硬阻断，评分≥90自动批准。适合原型实验。' },
                            ]).map(opt => (
                                <label key={opt.value}
                                    className={`flex items-start gap-3 px-3 py-2.5 rounded-lg cursor-pointer transition-all border ${config.executionMode === opt.value
                                            ? 'bg-purple-500/10 border-purple-500/30'
                                            : 'border-transparent hover:bg-[#27272a]/50'
                                        }`}>
                                    <input type="radio" name="executionMode" value={opt.value}
                                        checked={config.executionMode === opt.value}
                                        onChange={() => setConfig(prev => ({ ...prev, executionMode: opt.value }))}
                                        className="accent-purple-500 mt-1" />
                                    <div>
                                        <div className="text-sm text-[#e4e4e7]">{opt.icon} {opt.title}</div>
                                        <div className="text-[11px] text-[#71717a]">{opt.desc}</div>
                                    </div>
                                </label>
                            ))}
                        </div>
                    </section>

                    {/* ── Appearance ── */}
                    <section className="space-y-5">
                        <div className="flex items-center justify-between">
                            <h3 className="text-sm font-semibold text-[#e4e4e7]">🎨 外观与背景</h3>
                            <div className="flex items-center gap-2">
                                <span className="text-xs text-[#71717a]">{config.backgroundEnabled ? '已启用壁纸' : '纯色背景'}</span>
                                <button onClick={() => setConfig(prev => ({ ...prev, backgroundEnabled: !prev.backgroundEnabled }))}
                                    className={`w-9 h-5 rounded-full relative transition-colors ${config.backgroundEnabled ? 'bg-purple-500' : 'bg-[#3f3f46]'}`}>
                                    <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all duration-200 ${config.backgroundEnabled ? 'left-[18px]' : 'left-0.5'}`} />
                                </button>
                            </div>
                        </div>
                        <div className={`transition-all duration-300 ${config.backgroundEnabled ? 'opacity-100' : 'opacity-30 pointer-events-none grayscale'}`}>
                            <div className="relative h-40 rounded-xl overflow-hidden group border border-[#27272a] bg-[#18181b]">
                                {config.backgroundUrl ? (
                                    <>
                                        <div className="absolute inset-0 bg-cover bg-center" style={{ backgroundImage: `url(${config.backgroundUrl})` }} />
                                        <div className="absolute inset-0 bg-black" style={{ opacity: config.backgroundOpacity }} />
                                    </>
                                ) : (
                                    <div className="absolute inset-0 flex flex-col items-center justify-center text-[#3f3f46]">
                                        <ImageIcon className="w-8 h-8 mb-2 opacity-40" /><span className="text-xs">未设置壁纸</span>
                                    </div>
                                )}
                                <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity bg-black/50 backdrop-blur-[1px]">
                                    <label className="cursor-pointer flex items-center gap-2 px-5 py-2.5 bg-white/10 hover:bg-white/20 border border-white/10 backdrop-blur-md rounded-full text-xs text-white transition-all hover:scale-105">
                                        <Upload className="w-3.5 h-3.5" /> 更换壁纸
                                        <input type="file" accept="image/*" className="hidden" onChange={handleFileChange} />
                                    </label>
                                    {config.backgroundUrl && <button onClick={() => setConfig(prev => ({ ...prev, backgroundUrl: '' }))} className="ml-3 p-2.5 bg-red-500/20 hover:bg-red-500/40 text-red-200 rounded-full transition-colors border border-red-500/20"><Trash2 className="w-3.5 h-3.5" /></button>}
                                </div>
                                <div className="absolute bottom-0 left-0 right-0 py-3 px-4 bg-gradient-to-t from-black/90 via-black/50 to-transparent flex items-center gap-3">
                                    <span className="text-[10px] font-medium text-white/70 w-10 text-right">{Math.round(config.backgroundOpacity * 100)}%</span>
                                    <input type="range" min="0" max="0.95" step="0.05" value={config.backgroundOpacity} onChange={(e) => setConfig(prev => ({ ...prev, backgroundOpacity: parseFloat(e.target.value) }))} className="flex-1 h-1 bg-white/20 rounded-lg appearance-none cursor-pointer accent-purple-400" />
                                    <span className="text-[10px] text-white/40">遮罩</span>
                                </div>
                            </div>
                            <input type="text" value={config.backgroundUrl} onChange={(e) => setConfig(prev => ({ ...prev, backgroundUrl: e.target.value }))} placeholder="或者输入图片 URL..." className="w-full mt-3 bg-transparent border-b border-[#27272a] py-2 text-xs text-[#a1a1aa] focus:border-[#52525b] focus:text-[#e4e4e7] outline-none transition-colors" />
                        </div>
                    </section>

                    {/* ── Models ── */}
                    <section className="space-y-5">
                        <h3 className="text-sm font-semibold text-[#e4e4e7]">🤖 选择模型</h3>
                        <div className="flex flex-wrap gap-2.5">
                            {config.savedModels.map(model => (
                                <div key={model} onClick={() => setConfig(prev => ({ ...prev, modelName: model }))}
                                    className={`group relative px-3.5 py-2 rounded-lg border text-xs cursor-pointer transition-all select-none ${config.modelName === model ? 'bg-purple-500/10 border-purple-500/40 text-purple-300 font-medium shadow-sm shadow-purple-500/10' : 'bg-[#18181b] border-[#27272a] text-[#a1a1aa] hover:border-[#3f3f46] hover:text-[#d4d4d8]'}`}>
                                    {model}
                                    <button onClick={(e) => handleRemoveModel(e, model)} className="absolute -top-1.5 -right-1.5 w-4 h-4 bg-[#27272a] text-[#71717a] rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 hover:text-red-400 hover:bg-[#3f3f46] transition-all shadow-sm">×</button>
                                </div>
                            ))}
                            {isAddingModel ? (
                                <div className="flex items-center gap-1 px-3 py-2 bg-[#18181b] border border-[#3f3f46] rounded-lg">
                                    <input type="text" autoFocus value={newModelInput} onChange={(e) => setNewModelInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') handleAddModel(); if (e.key === 'Escape') setIsAddingModel(false); }} onBlur={() => setIsAddingModel(false)} placeholder="输入模型 ID" className="w-28 bg-transparent text-xs text-[#e4e4e7] outline-none" />
                                </div>
                            ) : (
                                <button onClick={() => setIsAddingModel(true)} className="px-3.5 py-2 rounded-lg border border-dashed border-[#3f3f46] text-[#52525b] hover:text-[#a1a1aa] hover:border-[#52525b] text-xs transition-colors flex items-center gap-1.5"><Plus className="w-3 h-3" /> 添加</button>
                            )}
                        </div>
                        <div className="grid grid-cols-2 gap-4 pt-1">
                            <div className="space-y-1.5">
                                <label className="text-[11px] text-[#71717a]">自定义模型 ID</label>
                                <input type="text" value={config.modelName} onChange={(e) => setConfig(prev => ({ ...prev, modelName: e.target.value }))} className="w-full bg-[#18181b] border border-[#27272a] rounded-lg px-3 py-2.5 text-xs text-[#e4e4e7] focus:border-[#3f3f46] outline-none transition-colors" />
                            </div>
                            <div className="space-y-1.5">
                                <label className="text-[11px] text-[#71717a]">图像模型 ID</label>
                                <input type="text" value={config.imageModelName || ''} onChange={(e) => setConfig(prev => ({ ...prev, imageModelName: e.target.value }))} placeholder="gpt-image-1" className="w-full bg-[#18181b] border border-[#27272a] rounded-lg px-3 py-2.5 text-xs text-[#e4e4e7] focus:border-[#3f3f46] outline-none transition-colors placeholder-[#3f3f46]" />
                            </div>
                        </div>
                    </section>

                    {/* ── Codex Proxy ── */}
                    <section className="space-y-5">
                        <div className="flex items-center justify-between">
                            <h3 className="text-sm font-semibold text-[#e4e4e7]">⚡ Codex 代理</h3>
                            <div className="flex items-center gap-2.5">
                                <span className="text-xs text-[#71717a]">{config.codexEnabled ? '已启用' : '未启用'}</span>
                                <button onClick={() => {
                                    const next = !config.codexEnabled;
                                    setConfig(prev => {
                                        const updated = { ...prev, codexEnabled: next };
                                        if (next) {
                                            const codexModels = ['gpt-5.3-codex', 'gpt-5.2-codex', 'gpt-5-codex', 'gpt-5', 'gpt-4'];
                                            const existing = new Set(prev.savedModels);
                                            const newModels = codexModels.filter(m => !existing.has(m));
                                            if (newModels.length > 0) updated.savedModels = [...prev.savedModels, ...newModels];
                                            if (!prev.modelName || !codexModels.includes(prev.modelName)) updated.modelName = 'gpt-5.3-codex';
                                        }
                                        return updated;
                                    });
                                    setPreflightResult(null);
                                }} className={`w-9 h-5 rounded-full relative transition-colors ${config.codexEnabled ? 'bg-emerald-500' : 'bg-[#3f3f46]'}`}>
                                    <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all duration-200 ${config.codexEnabled ? 'left-[18px]' : 'left-0.5'}`} />
                                </button>
                            </div>
                        </div>

                        <div className={`transition-all duration-300 ${config.codexEnabled ? 'opacity-100' : 'opacity-30 pointer-events-none'}`}>
                            <div className="bg-[#18181b] border border-[#27272a] rounded-xl p-5 space-y-5">
                                {/* Info banner */}
                                <div className="flex items-start gap-3 text-[11px] text-emerald-400/80 bg-emerald-500/5 rounded-lg p-3 border border-emerald-500/10">
                                    <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4 mt-0.5 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" /></svg>
                                    <div>需先运行 <a href="https://github.com/violettoolssite/codexProapi" target="_blank" rel="noreferrer" className="underline font-medium hover:text-emerald-300">codexProapi</a> 并在其 Web 界面添加账号，或点击下方「启动代理」一键拉起</div>
                                </div>

                                {/* Proxy URL */}
                                <div className="space-y-1.5">
                                    <label className="text-[11px] text-[#71717a]">代理地址</label>
                                    <input type="text" value={config.codexUrl} onChange={(e) => { setConfig(prev => ({ ...prev, codexUrl: e.target.value })); setPreflightResult(null); }}
                                        placeholder="http://localhost:1455/v1" className="w-full bg-[#0f0f11] border border-[#27272a] rounded-lg px-3 py-2.5 text-xs text-[#e4e4e7] focus:border-emerald-500/40 outline-none transition-colors placeholder-[#3f3f46]" />
                                </div>

                                {/* ── Proxy Control Panel ── */}
                                <div className="bg-[#0f0f11] border border-[#27272a] rounded-lg p-4 space-y-3">
                                    <div className="flex items-center justify-between">
                                        <div className="flex items-center gap-3">
                                            {/* Status dot */}
                                            <span className={`w-2.5 h-2.5 rounded-full ${proxyAction === 'starting' ? 'bg-amber-400 animate-pulse' :
                                                proxyStatus?.running || proxyStatus?.healthOk ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.4)]' :
                                                    proxyStatus?.lastError ? 'bg-red-400' : 'bg-zinc-500'
                                                }`} />
                                            <span className="text-xs text-[#e4e4e7]">
                                                {proxyAction === 'starting' ? '启动中…' :
                                                    proxyAction === 'stopping' ? '停止中…' :
                                                        proxyStatus?.running || proxyStatus?.healthOk ? '运行中' :
                                                            proxyStatus?.lastError ? '错误' : '未运行'}
                                            </span>
                                            {proxyStatus?.pid && (
                                                <span className="text-[10px] text-[#52525b] font-mono">PID {proxyStatus.pid}</span>
                                            )}
                                            {proxyStatus?.port && proxyStatus.running && (
                                                <span className="text-[10px] text-[#52525b] font-mono">:{proxyStatus.port}</span>
                                            )}
                                            {proxyStatus?.startMethod && proxyStatus.running && (
                                                <span className="text-[10px] text-[#3f3f46]">via {proxyStatus.startMethod}</span>
                                            )}
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                            {!(proxyStatus?.running || proxyStatus?.healthOk) ? (
                                                <button onClick={handleProxyStart} disabled={proxyLoading}
                                                    className="px-3 py-1.5 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 border border-emerald-500/20 rounded-lg text-[11px] font-medium transition-colors disabled:opacity-50 flex items-center gap-1.5">
                                                    {proxyLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
                                                    启动代理
                                                </button>
                                            ) : (
                                                <button onClick={handleProxyStop} disabled={proxyLoading}
                                                    className="px-3 py-1.5 bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/20 rounded-lg text-[11px] font-medium transition-colors disabled:opacity-50 flex items-center gap-1.5">
                                                    {proxyLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Square className="w-3 h-3" />}
                                                    停止
                                                </button>
                                            )}
                                            <button onClick={handleProxyRefresh} disabled={proxyLoading}
                                                className="p-1.5 hover:bg-[#27272a] text-[#71717a] hover:text-[#a1a1aa] rounded-lg transition-colors disabled:opacity-50">
                                                <RefreshCw className={`w-3.5 h-3.5 ${proxyLoading ? 'animate-spin' : ''}`} />
                                            </button>
                                        </div>
                                    </div>

                                    {proxyStatus?.lastError && (
                                        <div className="text-[11px] text-red-400/80 bg-red-500/5 rounded-lg p-2.5 border border-red-500/10 font-mono break-all">
                                            {proxyStatus.lastError}
                                        </div>
                                    )}
                                </div>

                                {/* Model list */}
                                <div className="text-[10px] text-[#52525b]">
                                    可用模型：<code className="text-emerald-400/60">gpt-5.3-codex</code> · <code className="text-emerald-400/60">gpt-5.2-codex</code> · <code className="text-emerald-400/60">gpt-5-codex</code> · <code className="text-emerald-400/60">gpt-5</code> · <code className="text-emerald-400/60">gpt-4</code>
                                </div>
                            </div>
                        </div>
                    </section>

                    {/* ── API Connection ── */}
                    <section className="space-y-5">
                        <h3 className="text-sm font-semibold text-[#e4e4e7]">🔗 API 连接</h3>
                        <div className="grid grid-cols-1 gap-4">
                            <div className="space-y-1.5">
                                <label className="text-[11px] text-[#71717a]">Base URL</label>
                                <input type="text" value={config.apiUrl} onChange={(e) => { setConfig(prev => ({ ...prev, apiUrl: e.target.value })); setPreflightResult(null); }}
                                    placeholder="https://api.openai.com/v1" className="w-full bg-[#18181b] border border-[#27272a] rounded-lg px-3 py-2.5 text-xs text-[#e4e4e7] focus:border-[#3f3f46] outline-none transition-colors placeholder-[#3f3f46]" />
                            </div>
                            <div className="space-y-1.5">
                                <label className="text-[11px] text-[#71717a]">API Key <span className="text-red-500/40">(仅内存存储)</span></label>
                                <input type="password" value={config.apiKey || ''} onChange={(e) => { setConfig(prev => ({ ...prev, apiKey: e.target.value })); setPreflightResult(null); }}
                                    placeholder="sk-..." className="w-full bg-[#18181b] border border-[#27272a] rounded-lg px-3 py-2.5 text-xs text-[#e4e4e7] focus:border-[#3f3f46] outline-none transition-colors placeholder-[#3f3f46]" />
                            </div>
                        </div>
                    </section>

                    {/* ── Connection Diagnostics ── */}
                    <section className="space-y-4 pt-2 border-t border-[#27272a]/40">
                        <div className="flex items-center justify-between">
                            <h3 className="text-sm font-semibold text-[#e4e4e7]">🩺 连接诊断</h3>
                            <div className="flex items-center gap-2">
                                <button onClick={() => runPreflight(false)} disabled={preflightLoading}
                                    className="px-4 py-2 bg-[#27272a] hover:bg-[#3f3f46] text-[#e4e4e7] text-xs rounded-lg transition-colors disabled:opacity-50 flex items-center gap-1.5 border border-[#3f3f46]">
                                    {preflightLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wifi className="w-3 h-3" />} 检测连接
                                </button>
                                <button onClick={() => runPreflight(true)} disabled={preflightLoading}
                                    className="px-4 py-2 bg-purple-500/10 hover:bg-purple-500/20 text-purple-300 text-xs rounded-lg transition-colors disabled:opacity-50 flex items-center gap-1.5 border border-purple-500/20">
                                    {preflightLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />} 深度检测
                                </button>
                            </div>
                        </div>

                        {preflightResult && (
                            <div className={`rounded-xl p-4 space-y-3 border ${preflightResult.ok ? 'bg-emerald-500/5 border-emerald-500/20' : 'bg-red-500/5 border-red-500/20'}`}>
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                        {badge && <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium rounded-full border ${badge.color}`}>{badge.icon} {badge.label}</span>}
                                        <span className="text-[11px] text-[#71717a]">阶段：{STAGE_LABELS[preflightResult.stage] || preflightResult.stage}</span>
                                    </div>
                                    <div className="flex items-center gap-3 text-[10px] text-[#52525b]">
                                        {preflightResult.latencyMs !== undefined && <span>{preflightResult.latencyMs}ms</span>}
                                        {preflightTime && <span>{preflightTime}</span>}
                                    </div>
                                </div>
                                <p className={`text-xs ${preflightResult.ok ? 'text-emerald-400' : 'text-red-400'}`}>{preflightResult.message}</p>
                                {preflightResult.statusCode && <div className="text-[10px] text-[#52525b]">HTTP {preflightResult.statusCode}{preflightResult.errorCode ? ` (${preflightResult.errorCode})` : ''}</div>}
                                {preflightResult.hints.length > 0 && (
                                    <div className="space-y-1.5 pt-1">
                                        <p className="text-[10px] text-[#71717a] font-medium">修复建议：</p>
                                        {preflightResult.hints.map((hint, i) => (
                                            <div key={i} className="flex items-start gap-2 text-[11px] text-[#a1a1aa]">
                                                <span className="text-purple-400 mt-0.5">•</span>
                                                <span className="font-mono break-all">{hint}</span>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                        {!preflightResult && !preflightLoading && <p className="text-[11px] text-[#52525b]">点击「检测连接」进行快速诊断，或「深度检测」额外验证模型调用能力。</p>}
                    </section>

                    {/* ── Advanced Import ── */}
                    <section className="pt-2 border-t border-[#27272a]/40">
                        <div className="flex items-center gap-2 cursor-pointer hover:text-[#d4d4d8] text-[#71717a] transition-colors select-none py-2" onClick={() => setIsAdvancedOpen(!isAdvancedOpen)}>
                            {isAdvancedOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                            <span className="text-xs font-medium">从 Python SDK / cURL 导入配置</span>
                        </div>
                        {isAdvancedOpen && (
                            <div className="mt-3 space-y-3 animate-in fade-in slide-in-from-top-2 duration-200 pb-2">
                                <textarea value={requestText} onChange={(e) => setRequestText(e.target.value)} placeholder={`from openai import OpenAI\nclient = OpenAI(\n  base_url="...",\n  api_key="..."\n)`}
                                    className="w-full h-28 bg-[#18181b] border border-[#27272a] rounded-lg p-3 text-[11px] font-mono text-[#a1a1aa] focus:border-[#3f3f46] outline-none resize-none custom-scrollbar" />
                                <div className="flex justify-between items-center">
                                    {parseStatus && <span className={`text-[11px] flex items-center gap-1 ${parseStatus.ok ? 'text-green-500' : 'text-red-500'}`}>{parseStatus.ok && <Check className="w-3 h-3" />} {parseStatus.text}</span>}
                                    <button onClick={handleParse} className="ml-auto px-4 py-2 bg-[#27272a] hover:bg-[#3f3f46] text-[#e4e4e7] text-xs rounded-lg transition-colors">自动解析</button>
                                </div>
                            </div>
                        )}
                    </section>
                </div>

                {/* Footer */}
                <div className="flex-shrink-0 px-8 py-5 border-t border-[#27272a]/60 flex justify-end gap-3">
                    <button onClick={onClose} className="px-5 py-2.5 hover:bg-[#27272a] text-[#a1a1aa] hover:text-[#e4e4e7] text-xs transition-colors rounded-lg">取消</button>
                    <button onClick={() => onSave(config)}
                        className="px-7 py-2.5 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-medium rounded-lg shadow-lg shadow-purple-900/20 transition-all hover:scale-[1.02] active:scale-[0.98]">
                        保存更改
                    </button>
                </div>
            </div>
        </div>
    );
};

export default SettingsPage;
