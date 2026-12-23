import { AppShell } from "@/components/layout/AppShell";
import { PanelHeader } from "@/ui/design-system";

function ViewPlaceholder({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="flex h-full flex-col">
      <PanelHeader title={title} subtitle={subtitle} />
      <div className="flex flex-1 items-center justify-center p-6 text-[13px] text-[var(--text-muted)]">
        Module en cours d'assemblage (Phase 2).
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AppShell
      views={{
        overview: <ViewPlaceholder title="Vue d'ensemble" subtitle="Statut GPU, onboarding et campagnes récentes" />,
        builder: <ViewPlaceholder title="Cible & Contigs" subtitle="Constructeur PDB et éditeur visuel de contigs" />,
        pipeline: <ViewPlaceholder title="Pipeline Studio" subtitle="DAG 11 étapes, paramètres dynamiques & console SSE" />,
        analytics: <ViewPlaceholder title="Explorateur & Analytics" subtitle="Scatter ECharts, tableau virtualisé & Mol* 3D" />,
        compare: <ViewPlaceholder title="Comparateur" subtitle="Comparaison 2–4 candidats & superposition 3D" />,
      }}
    />
  );
}
