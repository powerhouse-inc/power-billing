/**
 * Billing Connect Drive App root.
 * Keeps `function Editor` declaration so Powerhouse codegen preserves this file.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  AlertCircle,
  Loader2,
  LockKeyhole,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import {
  useCloseNode,
  useRenownAuthAsync,
  useSelectedNode,
  useSetPHAppConfig,
  useSetSelectedNode,
} from "@powerhousedao/reactor-browser";
import type { EditorProps } from "document-model";
import type {
  BillingErrorCode,
  Command,
  Directory,
  DirectoryHistoryPage,
  Evidence,
  InvoiceSnapshot,
  Policies,
  PolicyTurnOff,
  SubmissionDetail,
} from "../../billing/protocol.js";
import { AccessView, BootstrapView } from "./components/AccessView.js";
import { BillingIcon } from "./components/BillingIcon.js";
import { BillingShell } from "./components/BillingShell.js";
import { DraftPageShell } from "./components/DraftPageShell.js";
import { InvoiceRegister } from "./components/InvoiceRegister.js";
import type { PaymentsTab, ReviewTab } from "./components/InvoiceRegister.js";
import { Button } from "./components/Primitives.js";
import { SettingsView } from "./components/SettingsView.js";
import { SubmissionDetailView } from "./components/SubmissionDetailView.js";
import { editorConfig } from "./config.js";
import { useBillingDriveIcon } from "./hooks/useBillingDriveIcon.js";
import { useBillingWorkspace } from "./hooks/useBillingWorkspace.js";
import { BillingCommandError } from "./lib/billingClient.js";
import { computeSubmissionKey } from "./lib/draftLinks.js";
import {
  hasPendingPolicyRequestForAdmin,
  resolveDraftHeaderTitle,
} from "./lib/policiesAndHistory.js";
import {
  buildWorkspaceCollections,
  deriveRoleViewModel,
  findDraftForSubmission,
  formatDraftLocation,
  getEntriesForPage,
} from "./lib/roleViewModel.js";
import { usePrivateWorkspace } from "./private/index.js";
import type { BillingEntry, BillingPage } from "./types.js";
import { isFinalRejection, shortAddress } from "./vocabulary.js";

type OpenItem =
  | {
      kind: "draft";
      draftId: string;
      replacesSubmissionId?: string | null;
      returnedBy?: string | null;
      initialTitle?: string | null;
    }
  | { kind: "submission"; submissionId: string };

/** Move keyboard/screen-reader focus to the active screen's heading after view transitions (M4). */
function focusContentHeading() {
  if (typeof window === "undefined") return;
  const focus = () => {
    document
      .querySelector<HTMLElement>(".billing .bl-content h1")
      ?.focus({ preventScroll: true });
  };
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(focus);
  } else {
    focus();
  }
}

function AuthenticatedBillingApp({
  driveId,
  address,
  displayName,
  onSignInAgain,
  children,
}: {
  driveId: string;
  address: string;
  displayName: string;
  onSignInAgain: () => void;
  children?: ReactNode;
}) {
  const privateWs = usePrivateWorkspace({ address, driveId });
  const billingWs = useBillingWorkspace({ driveId, address });
  const selectedNode = useSelectedNode();
  const setSelectedNode = useSetSelectedNode();
  const closeSelectedNode = useCloseNode(selectedNode?.id);
  const hasOpenDocument =
    children !== null && children !== undefined && children !== false;

  const [selectedPage, setSelectedPage] = useState<BillingPage | null>(null);
  const [reviewTab, setReviewTab] = useState<ReviewTab>("Waiting for review");
  const [paymentsTab, setPaymentsTab] = useState<PaymentsTab>("Payment queue");
  const [openItem, setOpenItem] = useState<OpenItem | null>(null);
  const [lastKnownDraftTitles, setLastKnownDraftTitles] = useState<
    Readonly<Record<string, string | undefined>>
  >({});
  const [detailState, setDetailState] = useState<{
    submissionId: string | null;
    detail: SubmissionDetail | null;
    scope?: string;
    loading: boolean;
    error: string | null;
    errorCode: BillingErrorCode | null;
  }>({
    submissionId: null,
    detail: null,
    loading: false,
    error: null,
    errorCode: null,
  });
  const [notice, setNotice] = useState("");
  const [creatingDraft, setCreatingDraft] = useState(false);
  const [draftActionError, setDraftActionError] = useState<string | null>(null);
  // Kept in the private index of the drive holding each draft (ticket 10).
  const draftLinks = privateWs.links;
  const recordSubmission = privateWs.recordSubmission;

  const viewModel = useMemo(
    () =>
      billingWs.workspace ? deriveRoleViewModel(billingWs.workspace) : null,
    [billingWs.workspace],
  );

  const privateOnly = viewModel?.privateOnly ?? true;
  const canCreateDraft = viewModel?.canCreateDraft ?? !billingWs.loading;

  const defaultPage: BillingPage = viewModel?.defaultPage ?? "Drafts";
  const allowedPages: readonly BillingPage[] = viewModel?.allowedPages ?? [
    "Drafts",
    "Settings",
  ];
  const currentPage: BillingPage =
    selectedPage && allowedPages.includes(selectedPage)
      ? selectedPage
      : defaultPage;

  const collections = useMemo(
    () =>
      buildWorkspaceCollections({
        workspace: billingWs.workspace,
        viewModel,
        drafts: privateWs.drafts,
        locations: privateWs.locations,
        draftLinks,
        address,
        displayName,
        sourceLabel: privateWs.sourceLabel,
      }),
    [
      billingWs.workspace,
      viewModel,
      privateWs.drafts,
      privateWs.locations,
      draftLinks,
      address,
      displayName,
      privateWs.sourceLabel,
    ],
  );

  // Fetch full SubmissionDetail whenever a submission is opened
  const openSubmissionId =
    openItem?.kind === "submission" ? openItem.submissionId : null;
  const runCommand = billingWs.runCommand;
  const detailScope =
    !privateOnly && billingWs.workspace
      ? JSON.stringify([billingWs.endpointUrl, billingWs.workspace.me.roles])
      : undefined;

  useEffect(() => {
    if (!openSubmissionId || !detailScope) return;

    let cancelled = false;
    void runCommand({
      type: "getSubmission",
      submissionId: openSubmissionId,
    }).then((result) => {
      if (cancelled) return;
      if (result.ok && result.data.submission) {
        setDetailState({
          submissionId: openSubmissionId,
          detail: result.data.submission,
          scope: detailScope,
          loading: false,
          error: null,
          errorCode: null,
        });
      } else if (!result.ok) {
        setDetailState({
          submissionId: openSubmissionId,
          detail: null,
          loading: false,
          error: result.error.message,
          errorCode: result.error.code,
        });
      } else {
        setDetailState({
          submissionId: openSubmissionId,
          detail: null,
          loading: false,
          error: "Submission details were not returned by the server.",
          errorCode: "UNAVAILABLE",
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [openSubmissionId, runCommand, detailScope]);

  const activeDetail =
    detailScope &&
    detailState.scope === detailScope &&
    openSubmissionId &&
    detailState.submissionId === openSubmissionId
      ? detailState.detail
      : null;
  const detailLoading =
    Boolean(openSubmissionId && detailScope) &&
    (detailState.submissionId !== openSubmissionId || detailState.loading);
  const detailError =
    openSubmissionId && detailState.submissionId === openSubmissionId
      ? detailState.error
      : null;
  const detailErrorCode =
    openSubmissionId && detailState.submissionId === openSubmissionId
      ? detailState.errorCode
      : null;

  // M3: Move focus to the loaded submission heading (or unavailable heading) once getSubmission settles.
  useEffect(() => {
    if (!openSubmissionId || detailLoading) return;
    focusContentHeading();
  }, [openSubmissionId, detailLoading, activeDetail?.id, detailError]);

  const handleNavigate = useCallback(
    (dest: BillingPage) => {
      if (hasOpenDocument || selectedNode) {
        setSelectedNode(undefined);
      }
      setSelectedPage(dest);
      setOpenItem(null);
      setNotice("");
      setDraftActionError(null);
      focusContentHeading();
    },
    [hasOpenDocument, selectedNode, setSelectedNode],
  );

  const handleCloseDocument = useCallback(() => {
    if (selectedNode) {
      closeSelectedNode();
    } else {
      setSelectedNode(undefined);
    }
    focusContentHeading();
  }, [closeSelectedNode, selectedNode, setSelectedNode]);

  const handleCloseItem = useCallback(() => {
    setOpenItem(null);
    focusContentHeading();
  }, []);

  const handleOpenEntry = useCallback(
    (entry: BillingEntry) => {
      if (hasOpenDocument || selectedNode) {
        setSelectedNode(undefined);
      }
      setNotice("");
      setDraftActionError(null);
      if (entry.kind === "draft") {
        const entryTitle = entry.draftDoc.state.global.invoiceNo.trim() || null;
        setOpenItem({
          kind: "draft",
          draftId: entry.id,
          initialTitle: entryTitle,
        });
      } else {
        setOpenItem({ kind: "submission", submissionId: entry.id });
      }
      focusContentHeading();
    },
    [hasOpenDocument, selectedNode, setSelectedNode],
  );

  const handleOpenSubmission = useCallback(
    (submissionId: string) => {
      if (hasOpenDocument || selectedNode) {
        setSelectedNode(undefined);
      }
      setNotice("");
      setDraftActionError(null);
      setOpenItem({ kind: "submission", submissionId });
      focusContentHeading();
    },
    [hasOpenDocument, selectedNode, setSelectedNode],
  );

  const handleCreateDraft = useCallback(
    async (
      replacesSubmissionId?: string | null,
      returnedBy?: string | null,
    ) => {
      if (creatingDraft) return;
      if (hasOpenDocument || selectedNode) {
        setSelectedNode(undefined);
      }
      setCreatingDraft(true);
      setDraftActionError(null);
      try {
        const newDraftId = await privateWs.create();
        setOpenItem({
          kind: "draft",
          draftId: newDraftId,
          replacesSubmissionId: replacesSubmissionId ?? null,
          returnedBy: returnedBy ?? null,
        });
        focusContentHeading();
      } catch (err) {
        setDraftActionError(
          err instanceof Error
            ? err.message
            : "Could not create a private draft invoice.",
        );
      } finally {
        setCreatingDraft(false);
      }
    },
    [creatingDraft, hasOpenDocument, privateWs, selectedNode, setSelectedNode],
  );

  // ADR 0007 §2: correcting a returned invoice reopens the private draft it
  // was submitted from, so its history continues. A new draft is made only
  // when that draft is not on this device.
  const linkedCorrectionDraftId = useMemo(() => {
    if (openItem?.kind !== "submission") return null;
    const draftId = findDraftForSubmission(draftLinks, openItem.submissionId);
    return draftId && privateWs.drafts.some((d) => d.header.id === draftId)
      ? draftId
      : null;
  }, [openItem, draftLinks, privateWs.drafts]);

  const handleStartCorrection = useCallback(
    (replacesSubmissionId: string, returnedBy?: string | null) => {
      const draftId = findDraftForSubmission(draftLinks, replacesSubmissionId);
      const draftDoc = draftId
        ? privateWs.drafts.find((d) => d.header.id === draftId)
        : undefined;
      if (!draftId || !draftDoc) {
        void handleCreateDraft(replacesSubmissionId, returnedBy);
        return;
      }
      if (hasOpenDocument || selectedNode) {
        setSelectedNode(undefined);
      }
      setNotice("");
      setDraftActionError(null);
      setOpenItem({
        kind: "draft",
        draftId,
        replacesSubmissionId,
        returnedBy: returnedBy ?? null,
        initialTitle: draftDoc.state.global.invoiceNo.trim() || null,
      });
      focusContentHeading();
    },
    [
      draftLinks,
      privateWs.drafts,
      handleCreateDraft,
      hasOpenDocument,
      selectedNode,
      setSelectedNode,
    ],
  );

  const handleBootstrap = useCallback(
    async (input: {
      name: string;
      admin: { name: string; address: string };
    }) => {
      const result = await billingWs.runCommand({
        type: "bootstrap",
        name: input.name,
        admin: input.admin,
      });
      if (!result.ok) {
        throw new BillingCommandError(result.error);
      }
      setNotice(
        `Administrator assigned for ${input.name}. Continue setup in People and access.`,
      );
      focusContentHeading();
    },
    [billingWs],
  );

  const handleCommitDirectory = useCallback(
    async (next: Directory) => {
      const result = await billingWs.runCommand({
        type: "saveDirectory",
        directory: next,
      });
      if (!result.ok) {
        throw new BillingCommandError(result.error);
      }
    },
    [billingWs],
  );

  const handleSetPolicies = useCallback(
    async (revision: number, policies: Policies) => {
      const result = await billingWs.runCommand({
        type: "setPolicies",
        revision,
        policies,
      });
      if (!result.ok) {
        throw new BillingCommandError(result.error);
      }
    },
    [billingWs],
  );

  const handleRequestPolicyOff = useCallback(
    async (turnOff: PolicyTurnOff) => {
      const result = await billingWs.runCommand({
        type: "requestPolicyOff",
        turnOff,
      });
      if (!result.ok) {
        throw new BillingCommandError(result.error);
      }
    },
    [billingWs],
  );

  const handleConfirmPolicyOff = useCallback(
    async (requestId: string) => {
      const result = await billingWs.runCommand({
        type: "confirmPolicyOff",
        requestId,
      });
      if (!result.ok) {
        throw new BillingCommandError(result.error);
      }
    },
    [billingWs],
  );

  const handleCancelPolicyOff = useCallback(
    async (requestId: string) => {
      const result = await billingWs.runCommand({
        type: "cancelPolicyOff",
        requestId,
      });
      if (!result.ok) {
        throw new BillingCommandError(result.error);
      }
    },
    [billingWs],
  );

  const handleLoadDirectoryHistory = useCallback(
    async (opts?: {
      before?: string | null;
      limit?: number;
    }): Promise<DirectoryHistoryPage> => {
      const result = await billingWs.runCommand({
        type: "directoryHistory",
        ...(opts?.before ? { before: opts.before } : {}),
        ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
      });
      if (!result.ok) {
        throw new BillingCommandError(result.error);
      }
      if (!result.data.directoryHistory) {
        throw new BillingCommandError({
          code: "UNAVAILABLE",
          message:
            "The change history cannot be shown right now. Try again later, or ask the operator.",
        });
      }
      return result.data.directoryHistory;
    },
    [billingWs],
  );

  const handleSubmitDraft = useCallback(
    async (payload: {
      draftId: string;
      revision: number;
      submissionKey?: string;
      invoice: InvoiceSnapshot;
      evidence: Evidence[];
      replaces: string | null;
      changeNote?: string | null;
    }) => {
      const submissionKey =
        payload.submissionKey?.trim() ||
        (await computeSubmissionKey({
          draftId: payload.draftId,
          revision: payload.revision,
          replaces: payload.replaces,
        }));

      const result = await billingWs.runCommand({
        type: "submit",
        submissionKey,
        invoice: payload.invoice,
        evidence: payload.evidence,
        replaces: payload.replaces,
        ...(payload.replaces && payload.changeNote
          ? { changeNote: payload.changeNote }
          : {}),
      });

      if (!result.ok) {
        throw new BillingCommandError(result.error);
      }

      const submission = result.data.submission;
      if (submission) {
        let linkProblem = "";
        try {
          await recordSubmission({
            draftId: payload.draftId,
            submissionId: submission.id,
            submissionKey,
            submittedAt: submission.submittedAt,
            revision: payload.revision,
          });
        } catch (error) {
          linkProblem = ` Billing could not link your private draft to this submission: ${error instanceof Error ? error.message : "unknown error"}`;
        }
        setDetailState({
          submissionId: submission.id,
          detail: submission,
          scope: detailScope,
          loading: false,
          error: null,
          errorCode: null,
        });
        setOpenItem({ kind: "submission", submissionId: submission.id });
        setNotice(
          result.data.duplicate
            ? `${submission.invoiceNo} was already submitted; showing the published invoice.${linkProblem}`
            : `${submission.invoiceNo} submitted to ${billingWs.workspace?.organization?.name || "the organization"} for review.${linkProblem}`,
        );
      } else {
        setOpenItem(null);
        setNotice("Invoice submitted for review.");
      }
      focusContentHeading();
    },
    [billingWs, recordSubmission, detailScope],
  );

  const handleRunSubmissionCommand = useCallback(
    async (command: Command, successMessage: string) => {
      const result = await billingWs.runCommand(command);
      if (!result.ok) {
        throw new BillingCommandError(result.error);
      }
      if (result.data.submission) {
        setDetailState({
          submissionId: result.data.submission.id,
          detail: result.data.submission,
          scope: detailScope,
          loading: false,
          error: null,
          errorCode: null,
        });
      }
      setNotice(successMessage);
    },
    [billingWs, detailScope],
  );

  const orgName = billingWs.workspace?.organization?.name || "Organization";
  const meName = billingWs.workspace?.me.name || displayName;
  const scopeLabel =
    !privateOnly && billingWs.workspace
      ? viewModel?.isFormerMember
        ? `${displayName} · Former member`
        : viewModel?.hasFinanceAccess && !viewModel.isContributor
          ? `${orgName} · Finance`
          : viewModel?.hasFinanceAccess && viewModel.isContributor
            ? `${meName} · Personal & ${orgName} Finance`
            : `${meName} · Personal workspace`
      : `${displayName} · Private workspace`;

  const navSections = viewModel?.navSections ?? [
    { title: "Private workspace", items: ["Drafts"] },
  ];

  const isFinancePage = currentPage === "Review" || currentPage === "Payments";
  const pageEntries = getEntriesForPage(currentPage, collections);
  const summaryEntries = isFinancePage
    ? [...collections.reviewEntries, ...collections.paymentEntries]
    : collections.contributorEntries;

  const rejectedResubmittable = useMemo(
    () =>
      (billingWs.workspace?.mine ?? []).filter(
        (s) =>
          s.status === "REJECTED" &&
          s.rejection !== null &&
          !isFinalRejection(s) &&
          !s.replacedBy,
      ),
    [billingWs.workspace],
  );

  const openDraftId = openItem?.kind === "draft" ? openItem.draftId : null;
  const openDraftDoc =
    openDraftId !== null
      ? privateWs.drafts.find((d) => d.header.id === openDraftId)
      : undefined;
  const openDraftInvoiceNo = openDraftDoc?.state.global.invoiceNo.trim() || "";

  // Remember the last known title for an open draft so closing the private space
  // does not replace its heading with "Untitled draft".
  if (
    openDraftId &&
    openDraftInvoiceNo &&
    lastKnownDraftTitles[openDraftId] !== openDraftInvoiceNo
  ) {
    setLastKnownDraftTitles((prev) => ({
      ...prev,
      [openDraftId]: openDraftInvoiceNo,
    }));
  }

  const openDraftLastKnownTitle =
    openItem?.kind === "draft"
      ? (lastKnownDraftTitles[openItem.draftId] ??
        openItem.initialTitle ??
        null)
      : null;

  const isSyncedStorage =
    (viewModel?.hasFinanceAccess ?? false) ||
    privateWs.sourceLabel.startsWith("Personal Switchboard") ||
    Object.values(privateWs.locations).includes("personal");

  const shellLocked =
    viewModel !== null
      ? viewModel.shellLocked
      : billingWs.loading && !billingWs.workspace;

  const crumbTitle =
    openItem?.kind === "draft"
      ? resolveDraftHeaderTitle({
          invoiceNo: openDraftDoc?.state.global.invoiceNo,
          hasDraftDoc: Boolean(openDraftDoc),
          lastKnownTitle: openDraftLastKnownTitle,
          privateClosed: Boolean(privateWs.error),
        })
      : !privateOnly && openItem?.kind === "submission"
        ? activeDetail?.invoiceNo || "Submission"
        : currentPage === "Set up"
          ? viewModel?.mode === "setup"
            ? "Set up your team"
            : "Set up Billing"
          : currentPage;

  function renderMainContent() {
    // 1. Initial loading state before first workspace response
    if (billingWs.loading && !billingWs.workspace && !billingWs.error) {
      return (
        <div className="bl-empty">
          <span className="bl-spin" aria-hidden="true">
            <Loader2 aria-hidden="true" />
          </span>
          <h3>Loading Billing workspace…</h3>
          <p className="bl-note">
            Verifying your Renown session and organization permissions.
          </p>
        </div>
      );
    }

    // 2. Open draft editor wrapped in Billing page shell
    if (openItem?.kind === "draft") {
      const draftLocationLabel = formatDraftLocation(
        privateWs.locations[openItem.draftId],
        privateWs.sourceLabel,
      );
      return (
        <DraftPageShell
          draftId={openItem.draftId}
          draftDoc={openDraftDoc}
          draftLocationLabel={draftLocationLabel}
          lastKnownTitle={openDraftLastKnownTitle}
          privateClosed={Boolean(privateWs.error)}
          organizationName={orgName}
          endpointUrl={billingWs.endpointUrl}
          canSubmitToOrg={viewModel?.canSubmitToOrg ?? false}
          linkedSubmission={
            privateOnly ? null : (draftLinks.get(openItem.draftId) ?? null)
          }
          rejectedSubmissions={rejectedResubmittable}
          initialReplacesId={openItem.replacesSubmissionId}
          returnedBy={openItem.returnedBy ?? null}
          onBack={handleCloseItem}
          onOpenSubmission={(subId) => {
            setNotice("");
            setOpenItem({ kind: "submission", submissionId: subId });
          }}
          onSubmitDraft={handleSubmitDraft}
        />
      );
    }

    // 3. Open published submission detail wrapped in Billing page shell
    if (!privateOnly && openItem?.kind === "submission") {
      if (detailLoading && !activeDetail) {
        return (
          <div className="bl-empty">
            <span className="bl-spin" aria-hidden="true">
              <Loader2 aria-hidden="true" />
            </span>
            <h3>Loading submission…</h3>
          </div>
        );
      }
      if (detailError || !activeDetail) {
        const isRefusal =
          detailErrorCode === "FORBIDDEN" || detailErrorCode === "NOT_FOUND";
        return (
          <div className="bl-stack bl-settings-narrow">
            <h1 tabIndex={-1}>
              {isRefusal ? "Invoice not available" : "Could not load invoice"}
            </h1>
            {isRefusal ? (
              <div className="bl-callout" data-tone="slate">
                <LockKeyhole aria-hidden="true" />
                This invoice is not available to you.
              </div>
            ) : (
              <div className="bl-callout" role="alert" data-tone="red">
                <AlertCircle aria-hidden="true" />
                {detailError || "This submission could not be loaded."}
              </div>
            )}
            <div>
              <Button onClick={handleCloseItem}>Back to list</Button>
            </div>
          </div>
        );
      }
      return (
        <SubmissionDetailView
          detail={activeDetail}
          organizationName={billingWs.workspace?.organization?.name ?? null}
          endpointUrl={billingWs.endpointUrl}
          meAddress={billingWs.workspace?.me.address ?? address}
          meRoles={billingWs.workspace?.me.roles ?? []}
          separateApproverAndPayer={
            billingWs.workspace?.policies?.separateApproverAndPayer ?? null
          }
          notice={notice}
          loading={detailLoading}
          onBack={handleCloseItem}
          onRunCommand={handleRunSubmissionCommand}
          onOpenSubmission={(subId) => {
            setNotice("");
            setOpenItem({ kind: "submission", submissionId: subId });
          }}
          onStartCorrectionDraft={
            viewModel?.canCreateDraft ? handleStartCorrection : undefined
          }
          hasLinkedDraft={linkedCorrectionDraftId !== null}
        />
      );
    }

    // 4. Settings page (always reachable, includes Private workspace + Admin Access + Org info)
    if (currentPage === "Settings") {
      return (
        <SettingsView
          workspace={billingWs.workspace}
          address={address}
          displayName={displayName}
          endpointUrl={billingWs.endpointUrl}
          refreshing={billingWs.refreshing}
          privateSettings={privateWs.settings}
          onCommitDirectory={handleCommitDirectory}
          onSetPolicies={handleSetPolicies}
          onRequestPolicyOff={handleRequestPolicyOff}
          onConfirmPolicyOff={handleConfirmPolicyOff}
          onCancelPolicyOff={handleCancelPolicyOff}
          onLoadDirectoryHistory={handleLoadDirectoryHistory}
          onRefresh={() => billingWs.refresh()}
        />
      );
    }

    // 5. Bootstrap step 1 (unconfigured + host operator)
    if (viewModel?.mode === "bootstrap") {
      return (
        <BootstrapView
          me={billingWs.workspace?.me.address ?? address}
          defaultAdminName={displayName}
          onBootstrap={handleBootstrap}
        />
      );
    }

    // 6. Setup steps 2 & 3 (setup phase + administrator)
    if (viewModel?.mode === "setup" && billingWs.workspace?.directory) {
      return (
        <AccessView
          directory={billingWs.workspace.directory}
          me={billingWs.workspace.me.address}
          policies={billingWs.workspace.policies ?? null}
          policyRequest={billingWs.workspace.policyRequest ?? null}
          can={billingWs.workspace.can}
          onCommit={handleCommitDirectory}
          onSetPolicies={handleSetPolicies}
          onRequestPolicyOff={handleRequestPolicyOff}
          onConfirmPolicyOff={handleConfirmPolicyOff}
          onCancelPolicyOff={handleCancelPolicyOff}
          onLoadDirectoryHistory={handleLoadDirectoryHistory}
          onReloadWorkspace={() => billingWs.refresh()}
        />
      );
    }

    // 7. Admin-only in active mode (sees NO invoices; redirect cleanly to Settings)
    if (viewModel?.mode === "active" && !viewModel.canViewInvoices) {
      return (
        <SettingsView
          workspace={billingWs.workspace}
          address={address}
          displayName={displayName}
          endpointUrl={billingWs.endpointUrl}
          refreshing={billingWs.refreshing}
          privateSettings={privateWs.settings}
          onCommitDirectory={handleCommitDirectory}
          onSetPolicies={handleSetPolicies}
          onRequestPolicyOff={handleRequestPolicyOff}
          onConfirmPolicyOff={handleConfirmPolicyOff}
          onCancelPolicyOff={handleCancelPolicyOff}
          onLoadDirectoryHistory={handleLoadDirectoryHistory}
          onRefresh={() => billingWs.refresh()}
        />
      );
    }

    // 8. Invoice register (active contributor/finance OR private drafts fallback on no-access/pending-setup/error)
    return (
      <>
        {billingWs.error ? (
          <div
            className="bl-callout"
            role="alert"
            data-tone={
              billingWs.error.code === "UNAUTHENTICATED" ? "amber" : "red"
            }
            style={{ marginBottom: "16px" }}
          >
            <ShieldAlert aria-hidden="true" />
            <div className="bl-between" style={{ flex: 1 }}>
              <span>
                {billingWs.error.message}
                {billingWs.error.code === "UNAVAILABLE" &&
                billingWs.workspace &&
                billingWs.lastRefreshedAt
                  ? ` Showing cached data from ${new Date(billingWs.lastRefreshedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`
                  : ""}
              </span>
              <div className="bl-row">
                {billingWs.error.code === "UNAUTHENTICATED" ? (
                  <Button kind="primary" onClick={onSignInAgain}>
                    Sign in with Renown
                  </Button>
                ) : (
                  <Button onClick={() => void billingWs.refresh()}>
                    <RefreshCw aria-hidden="true" />
                    Retry
                  </Button>
                )}
              </div>
            </div>
          </div>
        ) : null}

        {viewModel?.mode === "unconfigured" ? (
          <div className="bl-callout" data-tone="blue">
            <LockKeyhole aria-hidden="true" />
            This organization has not set up Billing yet. You can work on
            private drafts here.
          </div>
        ) : null}

        {viewModel?.mode === "no-access" ? (
          <div
            className="bl-callout"
            data-tone="amber"
            style={{ marginBottom: "16px" }}
          >
            <LockKeyhole aria-hidden="true" />
            Your Renown account ({shortAddress(address)}) does not have active
            organization access in {orgName}. Your private drafts remain under
            your control.
          </div>
        ) : null}

        {viewModel?.mode === "pending-setup" ? (
          <div
            className="bl-callout"
            data-tone="blue"
            style={{ marginBottom: "16px" }}
          >
            <LockKeyhole aria-hidden="true" />
            {orgName} is finishing Billing setup. You can prepare private drafts
            now and submit once an administrator activates the workspace.
          </div>
        ) : null}

        {privateWs.error ? (
          <div
            className="bl-callout"
            role="alert"
            data-tone="red"
            style={{ marginBottom: "16px" }}
          >
            <AlertCircle aria-hidden="true" />
            Private workspace: {privateWs.error}
          </div>
        ) : null}

        {draftActionError ? (
          <div
            className="bl-callout"
            role="alert"
            data-tone="red"
            style={{ marginBottom: "16px" }}
          >
            <AlertCircle aria-hidden="true" />
            {draftActionError}
          </div>
        ) : null}

        <InvoiceRegister
          page={currentPage}
          headerNote={
            viewModel?.isFormerMember
              ? `${displayName} · Former member`
              : isFinancePage
                ? orgName
                : `${meName} · ${privateWs.sourceLabel}`
          }
          summaryEntries={summaryEntries}
          pageEntries={pageEntries}
          decidedEntries={collections.decidedEntries}
          closedPaymentEntries={collections.closedPaymentEntries}
          reviewTab={reviewTab}
          onReviewTabChange={setReviewTab}
          paymentsTab={paymentsTab}
          onPaymentsTabChange={setPaymentsTab}
          isFinancePage={isFinancePage}
          isFormerMember={viewModel?.isFormerMember ?? false}
          showSummary={
            (currentPage === "My invoices" && !viewModel?.isFormerMember) ||
            isFinancePage
          }
          notice={notice}
          canCreateDraft={canCreateDraft}
          creatingDraft={creatingDraft}
          loading={billingWs.loading || privateWs.loading}
          onOpen={handleOpenEntry}
          onOpenSubmission={privateOnly ? undefined : handleOpenSubmission}
          onCreateDraft={() => void handleCreateDraft()}
        />
      </>
    );
  }

  return (
    <BillingShell
      navSections={navSections}
      entries={collections.allVisibleEntries}
      counts={collections.counts}
      page={currentPage}
      crumbTitle={crumbTitle}
      documentTitle={selectedNode?.name || "Document"}
      sourceLabel={privateWs.sourceLabel}
      isSyncedStorage={isSyncedStorage}
      scopeLabel={scopeLabel}
      locked={shellLocked}
      hasContributorAccess={viewModel?.canSubmitToOrg ?? false}
      hasFinanceAccess={!privateOnly && !!viewModel?.hasFinanceAccess}
      canCreateDraft={canCreateDraft}
      creatingDraft={creatingDraft}
      settingsAlert={hasPendingPolicyRequestForAdmin(billingWs.workspace)}
      onNavigate={handleNavigate}
      onOpenEntry={handleOpenEntry}
      onCreateDraft={() => void handleCreateDraft()}
      onCloseDocument={handleCloseDocument}
      view={hasOpenDocument ? null : renderMainContent()}
    >
      {children}
    </BillingShell>
  );
}

/** Editor component for the Billing Drive App */
export default function Editor(props: EditorProps) {
  useSetPHAppConfig(editorConfig);
  useBillingDriveIcon(props.document);
  const auth = useRenownAuthAsync();
  const driveId = props.document?.header.id ?? "";

  let content;
  if (!driveId) {
    content = (
      <div className="bl-gate">
        <div
          className="bl-gate-card bl-stack"
          style={{ textAlign: "center", alignItems: "center" }}
        >
          <BillingIcon size={44} />
          <span className="bl-spin" aria-hidden="true">
            <Loader2 aria-hidden="true" />
          </span>
          <h2>Loading Billing drive…</h2>
        </div>
      </div>
    );
  } else if (auth.state === "resolving") {
    content = (
      <div className="bl-gate">
        <div
          className="bl-gate-card bl-stack"
          style={{ textAlign: "center", alignItems: "center" }}
        >
          <BillingIcon size={44} />
          <span className="bl-spin" aria-hidden="true">
            <Loader2 aria-hidden="true" />
          </span>
          <h2>Checking Renown sign-in…</h2>
          <p className="bl-note">
            Billing requires an authenticated Renown identity before loading
            private drafts or organization invoices.
          </p>
        </div>
      </div>
    );
  } else if (auth.state !== "authenticated" || !auth.address) {
    content = (
      <div className="bl-gate">
        <div className="bl-gate-card bl-stack">
          <div className="bl-row">
            <BillingIcon size={40} />
            <div>
              <h2>Sign in to Billing</h2>
              <p className="bl-note">Renown identity required</p>
            </div>
          </div>
          <p>
            Sign in with your Renown wallet to view your private drafts and
            organization invoices. Private storage and organization roles are
            scoped to your signed-in account.
          </p>
          {auth.error ? (
            <div className="bl-callout" role="alert" data-tone="red">
              <AlertCircle aria-hidden="true" />
              {auth.error.message}
            </div>
          ) : null}
          <Button
            kind="primary"
            disabled={auth.pending}
            onClick={() => auth.login()}
          >
            {auth.pending ? "Signing in…" : "Sign in with Renown"}
          </Button>
        </div>
      </div>
    );
  } else {
    const normalizedAddress = auth.address.toLowerCase();
    const displayName =
      auth.displayName || auth.ensName || shortAddress(normalizedAddress);

    content = (
      <AuthenticatedBillingApp
        key={`${driveId}:${normalizedAddress}`}
        driveId={driveId}
        address={normalizedAddress}
        displayName={displayName}
        onSignInAgain={() => auth.login()}
      >
        {props.children}
      </AuthenticatedBillingApp>
    );
  }

  return <div className="billing">{content}</div>;
}
