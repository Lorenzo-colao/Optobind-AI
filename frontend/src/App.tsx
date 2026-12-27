import { AppShell } from "@/components/layout/AppShell";
import { OverviewView } from "@/features/overview";
import { TargetBuilderView } from "@/features/target-builder";
import { PipelineBuilderView } from "@/features/pipeline-builder";
import { LiveRunView } from "@/features/live-run";
import { AnalyticsExplorerView } from "@/features/analytics";
import { CompareView } from "@/features/compare";
import { MolstarViewport, VariantInspector } from "@/features/viewer-3d";

export default function App() {
  return (
    <AppShell
      views={{
        overview: <OverviewView />,
        builder: (
          <TargetBuilderView
            viewerSlot={({ pdbText, format, filename, highlightedResidue, focusTarget, topOverlay }) => (
              <MolstarViewport
                pdbText={pdbText}
                format={format}
                filename={filename}
                highlightedResidue={highlightedResidue}
                focusTarget={focusTarget}
                colorMode="chain"
                reprMode="cartoon"
                showBonds
                compactToolbar
                flush
                topOverlay={topOverlay}
                emptyMessage="Inspectez un code PDB/UniProt ou importez un fichier pour prévisualiser la cible en 3D."
                className="h-full w-full"
              />
            )}
          />
        ),
        pipeline: <PipelineBuilderView />,
        "live-run": <LiveRunView />,
        analytics: (
          <AnalyticsExplorerView
            inspectorSlot={({
              runId,
              variant,
              rankIndex,
              totalCount,
              onPrevVariant,
              onNextVariant,
              isFocus3D,
              onToggleFocus3D,
            }) => (
              <VariantInspector
                runId={runId}
                variant={variant}
                rankIndex={rankIndex}
                totalCount={totalCount}
                onPrevVariant={onPrevVariant}
                onNextVariant={onNextVariant}
                isFocus3D={isFocus3D}
                onToggleFocus3D={onToggleFocus3D}
              />
            )}
          />
        ),
        compare: (
          <CompareView
            superpositionSlot={({
              structures,
              topOverlay,
              bottomLeftOverlay,
              superposeStyle,
              highlightedResidue,
              hoveredResidue,
              highlightedLabel,
              onSelectResidue,
              onHoverResidue,
            }) => (
              <MolstarViewport
                structures={structures}
                colorMode="chain"
                reprMode="cartoon"
                superposeStyle={superposeStyle}
                highlightedResidue={highlightedResidue}
                hoveredResidue={hoveredResidue}
                highlightedLabel={highlightedLabel}
                onSelectResidue={onSelectResidue}
                onHoverResidue={onHoverResidue}
                hideSuperposeLegend
                showBonds={false}
                compactToolbar
                flush
                topOverlay={topOverlay}
                bottomLeftOverlay={bottomLeftOverlay}
                emptyMessage="Sélectionnez au moins 2 candidats pour superposer leurs structures 3D."
                className="h-full w-full"
              />
            )}
          />
        ),
      }}
    />
  );
}
