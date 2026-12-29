import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  FileText,
  Send,
  Sparkles,
  Trash2,
  Upload,
  Zap,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { canPerform } from "../lib/saasEngine";
import {
  buildRagContextForQuestions,
  validateAssistantResponseCodes,
  type AssistantContextSnippet,
  type AssistantTaskType,
} from "../lib/localAssistant";
import {
  chunkText,
  deleteTechnicalDocument,
  extractTextFromUploadedFile,
  listTechnicalDocuments,
  saveTechnicalDocument,
  type TechnicalDocument,
} from "../lib/docKnowledgeBase";
import { QuestionBatcher, type BatcherState } from "../lib/assistantBatcher";
import { getAssistantStatus, sendAssistantChat, type AssistantStatusResponse } from "../lib/saasApi";

interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
  model?: string;
  verifiedCodes?: string[];
  flaggedCodes?: string[];
  sources?: AssistantContextSnippet[];
  offTopicRefused?: boolean;
  createdAt: string;
}

const TASK_MODES: Array<{ id: AssistantTaskType; label: string; placeholder: string }> = [
  { id: "chat", label: "Chat de Obras", placeholder: "Pergunte sobre composições, BDI, cronograma, medições, RDO ou uso do OrçaObras Pro..." },
  { id: "search", label: "Pesquisar Composições", placeholder: "Ex.: alvenaria de bloco cerâmico 14cm ou pintura acrílica em parede..." },
  { id: "similar", label: "Sugerir Semelhantes", placeholder: "Informe código ou descrição para sugerir composições semelhantes nas bases..." },
  { id: "explain", label: "Explicar Composição", placeholder: "Informe o código da composição (ex.: 87519) para detalhar insumos e custos..." },
  { id: "audit", label: "Inconsistências", placeholder: "Peça para explicar ou priorizar as inconsistências do orçamento ativo..." },
  { id: "memorial", label: "Memorial Descritivo", placeholder: "Ex.: Gere um memorial descritivo técnico estruturado por etapa do orçamento ativo..." },
  { id: "documents", label: "Consultar Documentos", placeholder: "Pergunte sobre normas, memoriais ou editais em PDF/TXT/MD cadastrados..." },
];

export const AssistantView: React.FC = () => {
  const { activeBudget, allBases, apiConfig, saas, currentRole } = useApp();
  const canManageDocs = canPerform(currentRole, "budget:write");
  const token = saas.cloudSession?.accessToken ?? "";
  const baseUrl = apiConfig.baseUrl || "https://orcaobras-api.vercel.app";

  const [taskType, setTaskType] = useState<AssistantTaskType>("chat");
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [batchState, setBatchState] = useState<BatcherState>({ queuedQuestions: [], remainingMs: 0 });
  const [serverStatus, setServerStatus] = useState<AssistantStatusResponse | null>(null);
  const [docs, setDocs] = useState<TechnicalDocument[]>([]);
  const [docMsg, setDocMsg] = useState<string | null>(null);

  const latestRef = useRef({ activeBudget, allBases, docs, taskType, baseUrl, token });
  latestRef.current = { activeBudget, allBases, docs, taskType, baseUrl, token };

  useEffect(() => {
    listTechnicalDocuments().then(setDocs);
  }, []);

  useEffect(() => {
    if (!token) return;
    getAssistantStatus(baseUrl, token).then(setServerStatus).catch(() => setServerStatus(null));
  }, [baseUrl, token]);

  const flushHandlerRef = useRef<(questions: string[]) => Promise<void>>(async () => {});
  flushHandlerRef.current = async (questions: string[]) => {
    const { activeBudget: b, allBases: bases, docs: dList, taskType: mode, baseUrl: url, token: tok } = latestRef.current;
    const rag = buildRagContextForQuestions(questions, mode, b, bases, dList);

    setMessages((prev) => [
      ...prev,
      {
        id: "u-" + Date.now(),
        role: "user",
        text: questions.length === 1 ? questions[0] : questions.map((q, i) => (i + 1) + ". " + q).join("\n"),
        createdAt: new Date().toISOString(),
      },
    ]);

    if (!tok) {
      setMessages((prev) => [
        ...prev,
        {
          id: "e-" + Date.now(),
          role: "error",
          text: "Conecte-se à conta na nuvem (Conta, Nuvem & Equipe) para enviar perguntas ao proxy autenticado do OpenRouter. Abaixo estão os trechos reais recuperados localmente:",
          sources: rag.snippets,
          createdAt: new Date().toISOString(),
        },
      ]);
      return;
    }

    setIsSending(true);
    try {
      const resp = await sendAssistantChat(url, tok, {
        questions,
        task_type: mode,
        context_snippets: rag.snippets,
        budget_summary: rag.budgetSummary,
      });
      const validated = validateAssistantResponseCodes(resp.answer, bases, b);
      setMessages((prev) => [
        ...prev,
        {
          id: "a-" + Date.now(),
          role: "assistant",
          text: validated.sanitizedText,
          model: resp.model,
          verifiedCodes: validated.verifiedCodes,
          flaggedCodes: validated.flaggedCodes,
          sources: resp.off_topic_refused ? [] : rag.snippets.slice(0, 6),
          offTopicRefused: resp.off_topic_refused,
          createdAt: new Date().toISOString(),
        },
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erro ao consultar o assistente.";
      setMessages((prev) => [
        ...prev,
        {
          id: "e-" + Date.now(),
          role: "error",
          text: msg,
          sources: rag.snippets.slice(0, 5),
          createdAt: new Date().toISOString(),
        },
      ]);
    } finally {
      setIsSending(false);
    }
  };

  const batcher = useMemo(
    () =>
      new QuestionBatcher({
        onFlush: (qs) => {
          void flushHandlerRef.current(qs);
        },
        onStateChange: (st) => setBatchState(st),
      }),
    []
  );

  useEffect(() => () => batcher.clear(), [batcher]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed) return;
    batcher.enqueue(trimmed);
    // U-033: quando o serviço de IA não está configurado, responder imediatamente sem esperar 10s na fila
    if (serverStatus && !serverStatus.configured) {
      batcher.flushNow();
    }
    setInput("");
  };

  const handleUploadDoc = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !canManageDocs) return;
    setDocMsg("Extraindo texto e indexando " + file.name + "...");
    try {
      const text = await extractTextFromUploadedFile(file);
      const chunks = chunkText(text);
      if (chunks.length === 0) {
        setDocMsg("Não foi possível extrair texto legível deste arquivo.");
      } else {
        const doc: TechnicalDocument = {
          id: "doc-" + Date.now(),
          fileName: file.name,
          mimeType: file.type || "text/plain",
          sizeBytes: file.size,
          chunks,
          uploadedAt: new Date().toISOString(),
        };
        await saveTechnicalDocument(doc);
        setDocs(await listTechnicalDocuments());
        setDocMsg("Documento indexado localmente (" + chunks.length + " trechos).");
      }
    } catch (err) {
      setDocMsg(err instanceof Error ? err.message : "Erro ao processar documento.");
    }
    e.target.value = "";
  };

  const handleDeleteDoc = async (id: string) => {
    if (!canManageDocs) return;
    await deleteTechnicalDocument(id);
    setDocs(await listTechnicalDocuments());
  };

  const activeModeMeta = TASK_MODES.find((m) => m.id === taskType) ?? TASK_MODES[0];
  const remainingSec = Math.ceil(batchState.remainingMs / 1000);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-white">
            <Bot className="h-6 w-6 text-blue-600" />
            Assistente Inteligente (OpenRouter + RAG Local)
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Focado exclusivamente em orçamento de obras e uso do OrçaObras Pro. Pesquisa inteligente nas suas bases e documentos com conferência automática de códigos.
          </p>
        </div>
        <div className="text-xs">
          {serverStatus ? (
            serverStatus.configured ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 font-semibold text-emerald-800">
                <CheckCircle2 className="h-3.5 w-3.5" /> OpenRouter ativo ({serverStatus.model})
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3 py-1 font-semibold text-amber-800">
                <AlertTriangle className="h-3.5 w-3.5" /> Assistente de IA aguardando configuração no servidor
              </span>
            )
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              Proxy seguro no servidor (chave nunca exposta no navegador)
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {TASK_MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setTaskType(m.id)}
            className={"rounded-lg px-3 py-1.5 text-xs font-semibold " + (taskType === m.id ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300")}
          >
            {m.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Chat principal */}
        <div className="flex flex-col rounded-xl border border-slate-200 bg-white lg:col-span-8 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex-1 space-y-3 overflow-y-auto p-4 min-h-[360px] max-h-[520px]">
            {messages.length === 0 && batchState.queuedQuestions.length === 0 && (
              <div className="py-12 text-center text-sm text-slate-400">
                <Sparkles className="mx-auto mb-2 h-7 w-7 text-blue-500" />
                Faça uma pergunta sobre suas bases ({allBases.length} carregada(s)), orçamento ativo ou documentos técnicos.
                <div className="mt-1 text-xs">Múltiplas mensagens enviadas em até 10 segundos são agrupadas em uma única chamada para economizar sua cota gratuita.</div>
              </div>
            )}

            {messages.map((m) => (
              <div key={m.id} className={"rounded-xl p-3 text-sm " + (m.role === "user" ? "ml-10 bg-blue-600 text-white" : m.role === "error" ? "border border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200" : "mr-6 border border-slate-200 bg-slate-50 text-slate-800 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-100")}>
                <div className="whitespace-pre-wrap">{m.text}</div>
                {m.flaggedCodes && m.flaggedCodes.length > 0 && (
                  <div className="mt-2 flex items-center gap-1.5 rounded bg-red-100 px-2 py-1 text-xs text-red-700">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    Pós-validação bloqueou código(s) inexistente(s) nas bases importadas: {m.flaggedCodes.join(", ")}
                  </div>
                )}
                {m.verifiedCodes && m.verifiedCodes.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {m.verifiedCodes.map((c) => (
                      <span key={c} className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-800">✓ {c}</span>
                    ))}
                  </div>
                )}
                {m.sources && m.sources.length > 0 && (
                  <div className="mt-2 border-t border-slate-200/70 pt-2 text-[11px] text-slate-500 dark:border-slate-700">
                    <div className="font-semibold">Fontes reais enviadas no contexto:</div>
                    {m.sources.map((s, idx) => (
                      <div key={idx} className="truncate">• {s.source}{s.code ? " [" + s.code + "]" : ""}{s.title ? " — " + s.title : ""}</div>
                    ))}
                  </div>
                )}
                {m.model && <div className="mt-1 text-[10px] opacity-60">Modelo: {m.model}</div>}
              </div>
            ))}

            {batchState.queuedQuestions.length > 0 && (
              <div className="ml-10 rounded-xl border border-dashed border-blue-400 bg-blue-50/70 p-3 text-xs text-blue-900 dark:border-blue-700 dark:bg-blue-950/30 dark:text-blue-200">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1 font-semibold">
                    <Clock className="h-3.5 w-3.5" /> Na fila ({batchState.queuedQuestions.length}) — enviando em {remainingSec}s...
                  </span>
                  <button
                    type="button"
                    onClick={() => batcher.flushNow()}
                    className="inline-flex items-center gap-1 rounded bg-blue-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-blue-700"
                  >
                    <Zap className="h-3 w-3" /> Enviar agora
                  </button>
                </div>
                <ul className="list-disc pl-4 space-y-0.5">
                  {batchState.queuedQuestions.map((q, i) => <li key={i}>{q}</li>)}
                </ul>
              </div>
            )}

            {isSending && (
              <div className="text-xs text-slate-400">Consultando OpenRouter com os trechos reais das bases...</div>
            )}
          </div>

          <form onSubmit={handleSubmit} className="flex items-center gap-2 border-t border-slate-200 p-3 dark:border-slate-800">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={activeModeMeta.placeholder}
              className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
            >
              <Send className="h-4 w-4" /> Enfileirar
            </button>
          </form>
        </div>

        {/* Documentos técnicos locais */}
        <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 lg:col-span-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-1.5 text-sm font-bold"><FileText className="h-4 w-4 text-blue-600" /> Documentos Técnicos ({docs.length})</h2>
            {canManageDocs && (
              <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold hover:bg-slate-200 dark:bg-slate-800">
                <Upload className="h-3.5 w-3.5" /> PDF/TXT/MD
                <input type="file" accept=".pdf,.txt,.md,.csv" className="hidden" onChange={handleUploadDoc} />
              </label>
            )}
          </div>
          <p className="text-[11px] text-slate-500">
            Cadastre editais, memoriais ou normas técnicas. Os arquivos ficam indexados apenas no IndexedDB do seu navegador.
          </p>
          {docMsg && <div className="rounded bg-blue-50 p-2 text-xs text-blue-700 dark:bg-blue-950/30 dark:text-blue-200">{docMsg}</div>}
          <div className="space-y-1.5">
            {docs.map((d) => (
              <div key={d.id} className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-2 text-xs dark:border-slate-800 dark:bg-slate-800/50">
                <div className="min-w-0 pr-2">
                  <div className="truncate font-semibold">{d.fileName}</div>
                  <div className="text-[10px] text-slate-400">{d.chunks.length} trechos indexados</div>
                </div>
                {canManageDocs && (
                  <button type="button" onClick={() => handleDeleteDoc(d.id)} className="text-red-500 hover:text-red-700">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};