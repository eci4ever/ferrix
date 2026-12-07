import { Button } from '@/components/ui/button'
export function AnalyzeWithAI({ serviceId, deploymentId }: { serviceId: string; deploymentId?: string }) {
  return <Button asChild variant="outline" size="sm"><a href={`/ai?service=${encodeURIComponent(serviceId)}${deploymentId ? `&deployment=${encodeURIComponent(deploymentId)}` : ''}`}>Analyze with AI</a></Button>
}
