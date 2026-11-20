import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react"
import type { DraftTx, Transaction, TxKind } from "@/lib/api"

/**
 * Which global sheet is open. Every "add" path in the app funnels into one
 * of these, so the flows stay identical wherever they start.
 */
export type TxEditorState =
  | {
      mode: "create"
      kind?: TxKind
      draft?: Partial<DraftTx>
      origin?: "manual" | "quick"
    }
  | { mode: "edit"; transaction: Transaction }
  | { mode: "duplicate"; transaction: Transaction }

interface UiState {
  addOpen: boolean
  editor: TxEditorState | null
  scanId: string | null
  detailId: string | null
  openAdd: () => void
  closeAdd: () => void
  openEditor: (state: TxEditorState) => void
  closeEditor: () => void
  openScan: (receiptId: string) => void
  closeScan: () => void
  openDetail: (transactionId: string) => void
  closeDetail: () => void
}

const Ctx = createContext<UiState | null>(null)

export function UiProvider({ children }: { children: ReactNode }) {
  const [addOpen, setAddOpen] = useState(false)
  const [editor, setEditor] = useState<TxEditorState | null>(null)
  const [scanId, setScanId] = useState<string | null>(null)
  const [detailId, setDetailId] = useState<string | null>(null)

  const openAdd = useCallback(() => setAddOpen(true), [])
  const closeAdd = useCallback(() => setAddOpen(false), [])
  const openEditor = useCallback((s: TxEditorState) => {
    setAddOpen(false)
    setDetailId(null)
    setEditor(s)
  }, [])
  const closeEditor = useCallback(() => setEditor(null), [])
  const openScan = useCallback((id: string) => {
    setAddOpen(false)
    setScanId(id)
  }, [])
  const closeScan = useCallback(() => setScanId(null), [])
  const openDetail = useCallback((id: string) => setDetailId(id), [])
  const closeDetail = useCallback(() => setDetailId(null), [])

  const value = useMemo(
    () => ({
      addOpen,
      editor,
      scanId,
      detailId,
      openAdd,
      closeAdd,
      openEditor,
      closeEditor,
      openScan,
      closeScan,
      openDetail,
      closeDetail,
    }),
    [
      addOpen,
      editor,
      scanId,
      detailId,
      openAdd,
      closeAdd,
      openEditor,
      closeEditor,
      openScan,
      closeScan,
      openDetail,
      closeDetail,
    ],
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useUi(): UiState {
  const v = useContext(Ctx)
  if (!v) throw new Error("useUi outside UiProvider")
  return v
}
