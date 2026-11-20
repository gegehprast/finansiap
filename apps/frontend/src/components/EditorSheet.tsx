import { useUi } from "@/components/app-state"
import {
  initialFromDraft,
  initialFromTransaction,
  TxForm,
} from "@/components/TxForm"
import { Sheet } from "@/components/ui"

export function EditorSheet() {
  const ui = useUi()
  const state = ui.editor
  if (!state) return null

  if (state.mode === "edit" || state.mode === "duplicate") {
    const isEdit = state.mode === "edit"
    return (
      <Sheet
        open
        onClose={ui.closeEditor}
        title={isEdit ? "Edit" : "Copy transaction"}
      >
        <TxForm
          key={`${state.mode}-${state.transaction.id}`}
          initial={initialFromTransaction(state.transaction, !isEdit)}
          transactionId={isEdit ? state.transaction.id : undefined}
          onSaved={ui.closeEditor}
        />
      </Sheet>
    )
  }

  const initial = state.draft
    ? initialFromDraft(state.draft)
    : { kind: state.kind ?? "expense" }
  const title = {
    expense: "Expense",
    income: "Income",
    transfer: "Transfer",
    exchange: "Exchange",
    adjustment: "Adjustment",
  }[initial.kind ?? "expense"]
  return (
    <Sheet open onClose={ui.closeEditor} title={title}>
      <TxForm
        key={JSON.stringify(state)}
        initial={initial}
        flags={state.draft?.flags}
        origin={state.origin ?? "manual"}
        autoFocusAmount={!state.draft}
        onSaved={ui.closeEditor}
      />
    </Sheet>
  )
}
