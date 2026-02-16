import { ChevronDown, Sparkles, Map, MessageCircleQuestion, Bug, Send, Square } from 'lucide-react';
import { useState, useRef, useEffect, type KeyboardEvent } from 'react';

interface AgentInputProps {
    onSendMessage: (text: string) => void;
    isTyping?: boolean;
    activeModel?: string;
    availableModels?: string[];
    onModelSelect?: (model: string) => void;
    activeMode?: 'agent' | 'plan' | 'ask' | 'debug';
    onModeSelect?: (mode: 'agent' | 'plan' | 'ask' | 'debug') => void;
    onStop?: () => void;
    isAsking?: boolean; // New prop
}

const MODES = [
    { id: 'agent', label: 'Agent', icon: Sparkles },
    { id: 'plan', label: 'Plan', icon: Map },
    { id: 'ask', label: 'Ask', icon: MessageCircleQuestion },
    { id: 'debug', label: 'Debug', icon: Bug },
] as const;

const AgentInput = ({
    onSendMessage,
    isTyping,
    activeModel,
    availableModels = [],
    onModelSelect,
    activeMode = 'agent',
    onModeSelect,
    onStop,
    isAsking
}: AgentInputProps) => {
    const [input, setInput] = useState('');
    const [showModelDropdown, setShowModelDropdown] = useState(false);
    const [showModeDropdown, setShowModeDropdown] = useState(false);
    const modelDropdownRef = useRef<HTMLDivElement>(null);
    const modeDropdownRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (modelDropdownRef.current && !modelDropdownRef.current.contains(event.target as Node)) {
                setShowModelDropdown(false);
            }
            if (modeDropdownRef.current && !modeDropdownRef.current.contains(event.target as Node)) {
                setShowModeDropdown(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (input.trim()) {
                onSendMessage(input);
                setInput('');
            }
        }
    };

    const ActiveModeIcon = MODES.find(m => m.id === activeMode)?.icon || Sparkles;

    return (
        <div className="border-t border-[#27272a]/50 bg-[#18181b]/80 p-4 flex flex-col gap-3 flex-shrink-0 backdrop-blur-md relative">
            {/* Input Container */}
            <div className={`bg-[#09090b] border ${isTyping ? 'border-blue-500/50' : 'border-[#27272a]'} rounded-xl p-3 flex flex-col gap-2 transition-all relative group`}>
                <textarea
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={handleKeyDown}
                    disabled={isTyping}
                    className="w-full bg-transparent text-[#e4e4e7] text-sm resize-none outline-none placeholder-[#52525b] min-h-[60px] custom-scrollbar disabled:opacity-50"
                    placeholder={
                        isTyping ? "Agent is working..." :
                            isAsking ? "回答问题并继续..." :
                                "输入指令，使用 @ 引用文件，/ 调用命令..."
                    }
                />

                {/* Send/Stop Button */}
                <div className="absolute right-3 bottom-14">
                    <button
                        onClick={() => {
                            if (isTyping) {
                                onStop?.();
                            } else if (input.trim()) {
                                onSendMessage(input);
                                setInput('');
                            }
                        }}
                        className={`p-1.5 rounded-lg transition-colors ${isTyping
                            ? 'bg-red-500/10 text-red-500 hover:bg-red-500/20'
                            : input.trim()
                                ? 'bg-blue-500 text-white hover:bg-blue-600'
                                : 'bg-[#27272a] text-[#52525b] cursor-not-allowed'
                            }`}
                        disabled={!isTyping && !input.trim()}
                    >
                        {isTyping ? <Square className="w-4 h-4 fill-current" /> : <Send className="w-4 h-4" />}
                    </button>
                </div>

                <div className="flex items-center justify-between mt-1">
                    <div className="flex items-center gap-2 relative">
                        {/* Mode Selector */}
                        <div
                            className="flex items-center gap-1.5 px-2 py-1 rounded-md border border-[#27272a] bg-[#18181b] hover:bg-[#27272a] cursor-pointer transition-colors group/pill relative"
                            onClick={() => setShowModeDropdown(!showModeDropdown)}
                            ref={modeDropdownRef}
                        >
                            <span className="text-[#a1a1aa] group-hover/pill:text-[#e4e4e7]"><ActiveModeIcon className="w-3.5 h-3.5" /></span>
                            <span className="text-xs font-medium text-[#e4e4e7] capitalize">{activeMode}</span>
                            <ChevronDown className={`w-3 h-3 text-[#52525b] transition-transform ${showModeDropdown ? 'rotate-180' : ''}`} />

                            {showModeDropdown && (
                                <div className="absolute bottom-full left-0 mb-2 w-32 bg-[#18181b] border border-[#27272a] rounded-lg shadow-xl overflow-hidden z-20 animate-fade-in origin-bottom-left">
                                    {MODES.map((mode) => (
                                        <div
                                            key={mode.id}
                                            className={`px-3 py-2 text-xs flex items-center gap-2 hover:bg-[#27272a] cursor-pointer transition-colors
                                                ${activeMode === mode.id ? 'text-[#e4e4e7] bg-[#2a2a2b]' : 'text-[#a1a1aa]'}
                                            `}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onModeSelect?.(mode.id);
                                                setShowModeDropdown(false);
                                            }}
                                        >
                                            <mode.icon className="w-3.5 h-3.5" />
                                            <span className="capitalize">{mode.label}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        {/* Model Selector */}
                        <div
                            className="flex items-center gap-1.5 px-2 py-1 rounded-md border border-[#27272a] bg-[#18181b] hover:bg-[#27272a] cursor-pointer transition-colors relative"
                            onClick={() => setShowModelDropdown(!showModelDropdown)}
                            ref={modelDropdownRef}
                        >
                            <span className="text-xs text-[#e4e4e7]">
                                {activeModel || 'Select Model'}
                            </span>
                            <ChevronDown className={`w-3 h-3 text-[#52525b] transition-transform ${showModelDropdown ? 'rotate-180' : ''}`} />

                            {showModelDropdown && (
                                <div className="absolute bottom-full left-0 mb-2 w-48 bg-[#18181b] border border-[#27272a] rounded-lg shadow-xl overflow-hidden z-20 animate-fade-in origin-bottom-left">
                                    {availableModels.length > 0 ? (
                                        availableModels.map((model) => (
                                            <div
                                                key={model}
                                                className={`px-3 py-2 text-xs hover:bg-[#27272a] cursor-pointer transition-colors
                                                    ${activeModel === model ? 'text-[#e4e4e7] bg-[#2a2a2b]' : 'text-[#a1a1aa]'}
                                                `}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    onModelSelect?.(model);
                                                    setShowModelDropdown(false);
                                                }}
                                            >
                                                {model}
                                            </div>
                                        ))
                                    ) : (
                                        <div className="px-3 py-2 text-xs text-[#52525b]">No models available</div>
                                    )}
                                    <div className="border-t border-[#27272a] px-3 py-2 text-[10px] text-[#52525b] bg-[#09090b]">
                                        Configure in Settings
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>
            <div className="h-4 flex items-center justify-center">
                {isTyping && <span className="text-xs text-[#a1a1aa] animate-pulse">Agent is thinking...</span>}
            </div>
        </div>
    );
};

export default AgentInput;
