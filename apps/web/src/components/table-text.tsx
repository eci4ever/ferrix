import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Copy, Ellipsis } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export type TableTextOptions = { lines?: 1 | 2; short?: number; copy?: boolean }

/** Display-only shortening: callers retain the original value for filtering/sorting. */
export function TableText({ text, label, children, lines = 1, short, copy = true }: TableTextOptions & { text: string; label: string; children?: ReactNode }) {
  const content = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState('')
  const abbreviated = short !== undefined && short > 0 && text.length > short
  const display = abbreviated ? `${text.slice(0, short)}…` : text
  useEffect(() => {
    const element = content.current
    if (!element) return
    const measure = () => setOverflow(element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text, lines, display])
  async function copyValue() {
    try { await navigator.clipboard.writeText(text); setMessage('Copied full value.') }
    catch { setMessage('Could not copy. Select the text above to copy it manually.') }
  }
  return <div className="flex w-fit max-w-64 items-start gap-1 sm:max-w-96">
    <div ref={content} className={lines === 2 ? 'min-w-0 whitespace-normal line-clamp-2 [overflow-wrap:anywhere]' : 'min-w-0 truncate'}>{children ?? display}</div>
    {overflow || abbreviated ? <>
      <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon-sm" className="size-11 shrink-0 sm:size-8" aria-label={`Show full ${label}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => { setMessage(''); setOpen(true) }}><Ellipsis aria-hidden="true" /></Button></TooltipTrigger><TooltipContent className="whitespace-normal [overflow-wrap:anywhere]"><span className="line-clamp-6">{text}</span></TooltipContent></Tooltip>
      <Dialog open={open} onOpenChange={setOpen}><DialogContent aria-modal="true" className="max-h-[85svh] overflow-y-auto overscroll-contain sm:max-w-xl"><DialogHeader><DialogTitle>Full {label}</DialogTitle><DialogDescription>Complete cell value.</DialogDescription></DialogHeader><p className="min-w-0 select-text whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{text}</p>{copy ? <Button type="button" variant="outline" className="self-start" onClick={() => void copyValue()}><Copy aria-hidden="true" />Copy full value</Button> : null}<p role="status" className="text-sm text-muted-foreground">{message}</p></DialogContent></Dialog>
    </> : null}
  </div>
}
