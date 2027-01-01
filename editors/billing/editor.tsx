/**
 * Billing Connect Drive App root.
 * Keeps `function Editor` declaration so Powerhouse codegen preserves this file.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import {
  AlertCircle,
  CircleCheck,
  Loader2,
  LockKeyhole,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import {
  useCloseNode,
  useRenownAuthAsync,
  useSearchParams,
  useSelectedNode,
  useSetPHAppConfig,
  useSetSearchParams,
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
  OrganizationBillingDetails,
  Policies,
  PolicyTurnOff,
  SubmissionDetail,
} from "../../billing/protocol.js";
import { AccessView, BootstrapView } from "./components/AccessView.js";
import type { AccessTab } from "./components/AccessView.js";
import { BillingIcon } from "./components/BillingIcon.js";
import { BillingShell } from "./components/BillingShell.js";
import { DraftActionError } from "./components/DraftActionError.js";
import { DraftPageShell } from "./components/DraftPageShell.js";
import { InvoiceRegister } from "./components/InvoiceRegister.js";
import type { PaymentsTab, ReviewTab } from "./components/InvoiceRegister.js";
import { Button } from "./components/Primitives.js";
import { SettingsView } from "./components/SettingsView.js";
import type { SettingsTab } from "./components/SettingsView.js";
import { SubmissionDetailView } from "./components/SubmissionDetailView.js";
import { editorConfig } from "./config.js";
import { useBillingDriveIcon } from "./hooks/useBillingDriveIcon.js";
import { useBillingWorkspace } from "./hooks/useBillingWorkspace.js";
import { useSyncIndicator } from "./hooks/useSyncIndicator.js";
import { BILLING_DRIVE_ICON } from "./lib/billing-icon.js";
import { BillingCommandError } from "./lib/billingClient.js";
import {
  DEFAULT_PAYMENTS_TAB,
  DEFAULT_REVIEW_TAB,
  DEFAULT_SETTINGS_ACCESS_TAB,
  billingRouteSearch,
  definedSearch,
  readBillingRoute,
} from "./lib/billingRoute.js";
import type { BillingRoute, BillingRouteItem } from "./lib/billingRoute.js";
import { computeSubmissionKey } from "./lib/draftLinks.js";
import { startDriveAppInstall } from "./lib/drive-app-install.js";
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
import type { BillingEntry, BillingPage, DraftBillingEntry } from "./types.js";
import { isFinalRejection, shortAddress } from "./vocabulary.js";
import { isPlain, plainError } from "./lib/plain-error.js";

type OpenItem =
  | {
      kind: "draft";
      draftId: string;
      replacesSubmissionId?: string | null;
      returnedBy?: string | null;
      initialTitle?: string | null;
    }
  | { kind: "submission"; submissionId: string };

/** What the URL cannot carry about an open draft: kept for this session. */
interface DraftExtras {
  returnedBy?: string | null;
  initialTitle?: string | null;
}

/** Keys typed into a field must not close the invoice. */
/** How long a brief notice, such as "Draft deleted", stays on screen. */
const BRIEF_NOTICE_MS = 5000;

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.isContentEditable === true
  );
}

/** True when the view holds a form field or an open dialog (not read-only). */
function hasOpenFormOrDialog(root: HTMLElement): boolean {
  if (typeof root.querySelector !== "function") return false;
  return root.querySelector("input, textarea, select, dialog[open]") !== null;
}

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

  // C10: the page, list tab and open invoice live in the URL, through
  // Connect's router, so Back, Forward, reload and deep links keep them.
  const searchParams = useSearchParams();
  const setSearchParams = useSetSearchParams();
  const route = useMemo(() => readBillingRoute(searchParams), [searchParams]);
  const selectedPage = route.page;
  const reviewTab: ReviewTab = route.reviewTab;
  const paymentsTab: PaymentsTab = route.paymentsTab;
  const [draftExtras, setDraftExtras] = useState<
    Readonly<Partial<Record<string, DraftExtras>>>
  >({});
  // A10: the register row (or button) that opened the current invoice.
  const [returnFocusKey, setReturnFocusKey] = useState<string | null>(null);
  const openItem: OpenItem | null = useMemo(() => {
    const open = route.open;
    if (!open) return null;
    if (open.kind === "submission") return open;
    const extras = draftExtras[open.draftId];
    return {
      kind: "draft",
      draftId: open.draftId,
      replacesSubmissionId: open.replacesSubmissionId,
      returnedBy: extras?.returnedBy ?? null,
      initialTitle: extras?.initialTitle ?? null,
    };
  }, [route.open, draftExtras]);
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
  // A notice that clears itself, such as "Draft deleted". A new object per
  // notice restarts the clock when the same text is shown twice in a row.
  const [briefNotice, setBriefNotice] = useState<{ text: string } | null>(null);
  useEffect(() => {
    if (!briefNotice || notice !== briefNotice.text) return;
    const timer = setTimeout(() => {
      setNotice((current) => (current === briefNotice.text ? "" : current));
    }, BRIEF_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice, briefNotice]);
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

  // A9: the open invoice's row in the workspace; when its updatedAt moves
  // (a background refresh saw a change), the detail is fetched again.
  const openSubmissionUpdatedAt = useMemo(() => {
    const ws = billingWs.workspace;
    if (!openSubmissionId || !ws) return null;
    for (const list of [
      ws.mine,
      ws.review,
      ws.decided ?? [],
      ws.payments,
      ws.closedPayments ?? [],
      ws.paid ?? [],
    ]) {
      const row = list.find((s) => s.id === openSubmissionId);
      if (row) return row.updatedAt;
    }
    return null;
  }, [billingWs.workspace, openSubmissionId]);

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
          error: "We couldn't load this invoice. Please try again.",
          errorCode: "UNAVAILABLE",
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [openSubmissionId, runCommand, detailScope, openSubmissionUpdatedAt]);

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

  /**
   * Moves to `next` through the host's navigation (C10). From an open drive
   * document, it returns to the app with the params, as the drive app docs
   * describe for `setSelectedNode(undefined, { search })`.
   */
  const navigateTo = useCallback(
    (next: BillingRoute, options?: { replace?: boolean }) => {
      const search = billingRouteSearch(next);
      if (hasOpenDocument || selectedNode) {
        setSelectedNode(undefined, {
          search: definedSearch(search),
          ...(options?.replace ? { replace: true } : {}),
        });
      } else {
        setSearchParams(search, options);
      }
    },
    [hasOpenDocument, selectedNode, setSelectedNode, setSearchParams],
  );

  const openRouteItem = useCallback(
    (item: BillingRouteItem) => {
      navigateTo({ ...route, page: currentPage, open: item });
    },
    [navigateTo, route, currentPage],
  );

  const handleNavigate = useCallback(
    (dest: BillingPage) => {
      navigateTo({
        page: dest,
        reviewTab: DEFAULT_REVIEW_TAB,
        paymentsTab: DEFAULT_PAYMENTS_TAB,
        settingsTab: null,
        settingsAccessTab: DEFAULT_SETTINGS_ACCESS_TAB,
        open: null,
      });
      setReturnFocusKey(null);
      setNotice("");
      setDraftActionError(null);
      focusContentHeading();
    },
    [navigateTo],
  );

  const handleReviewTabChange = useCallback(
    (tab: ReviewTab) => {
      navigateTo(
        { ...route, page: currentPage, reviewTab: tab },
        { replace: true },
      );
    },
    [navigateTo, route, currentPage],
  );

  const handlePaymentsTabChange = useCallback(
    (tab: PaymentsTab) => {
      navigateTo(
        { ...route, page: currentPage, paymentsTab: tab },
        { replace: true },
      );
    },
    [navigateTo, route, currentPage],
  );

  const handleSettingsTabChange = useCallback(
    (next: { tab: SettingsTab; accessTab: AccessTab }) => {
      navigateTo(
        {
          ...route,
          page: currentPage,
          settingsTab: next.tab,
          settingsAccessTab: next.accessTab,
        },
        { replace: true },
      );
    },
    [navigateTo, route, currentPage],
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
    navigateTo({ ...route, open: null });
    // The register focuses the row that opened the invoice (A10).
    if (!returnFocusKey) focusContentHeading();
  }, [navigateTo, route, returnFocusKey]);

  const openDraft = useCallback(
    (
      draftId: string,
      extras: DraftExtras & { replacesSubmissionId?: string | null },
    ) => {
      setDraftExtras((prev) => ({
        ...prev,
        [draftId]: {
          returnedBy: extras.returnedBy ?? null,
          initialTitle: extras.initialTitle ?? null,
        },
      }));
      openRouteItem({
        kind: "draft",
        draftId,
        replacesSubmissionId: extras.replacesSubmissionId ?? null,
      });
    },
    [openRouteItem],
  );

  const handleOpenEntry = useCallback(
    (entry: BillingEntry) => {
      setNotice("");
      setDraftActionError(null);
      setReturnFocusKey(entry.key);
      if (entry.kind === "draft") {
        const entryTitle = entry.draftDoc.state.global.invoiceNo.trim() || null;
        openDraft(entry.id, { initialTitle: entryTitle });
      } else {
        openRouteItem({ kind: "submission", submissionId: entry.id });
      }
      focusContentHeading();
    },
    [openDraft, openRouteItem],
  );

  const handleOpenSubmission = useCallback(
    (submissionId: string) => {
      setNotice("");
      setDraftActionError(null);
      setReturnFocusKey(`view:${submissionId}`);
      openRouteItem({ kind: "submission", submissionId });
      focusContentHeading();
    },
    [openRouteItem],
  );

  /** Opens another invoice from inside an open one (links, replacements). */
  const handleFollowSubmission = useCallback(
    (submissionId: string) => {
      setNotice("");
      openRouteItem({ kind: "submission", submissionId });
    },
    [openRouteItem],
  );

  const handleCreateDraft = useCallback(
    async (
      replacesSubmissionId?: string | null,
      returnedBy?: string | null,
    ) => {
      if (creatingDraft) return;
      setCreatingDraft(true);
      setDraftActionError(null);
      try {
        const newDraftId = await privateWs.create({
          organizationBillingDetails:
            billingWs.workspace?.billingDetails ?? null,
        });
        openDraft(newDraftId, {
          replacesSubmissionId: replacesSubmissionId ?? null,
          returnedBy: returnedBy ?? null,
        });
        focusContentHeading();
      } catch (err) {
        setDraftActionError(plainError(err, "create your private draft"));
      } finally {
        setCreatingDraft(false);
      }
    },
    [creatingDraft, privateWs, openDraft, billingWs.workspace],
  );

  // Ticket 41: delete a private draft from the lists. Only the private draft
  // goes; a submission made from it stays with the organization.
  const deletePrivateDraft = privateWs.deleteDraft;
  const handleDeleteDraft = useCallback(
    async (entry: DraftBillingEntry) => {
      setDraftActionError(null);
      await deletePrivateDraft(entry.id);
      if (openItem?.kind === "draft" && openItem.draftId === entry.id) {
        handleCloseItem();
      }
      const text = `Draft "${entry.invoiceNo}" deleted.`;
      setNotice(text);
      setBriefNotice({ text });
    },
    [deletePrivateDraft, openItem, handleCloseItem],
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
      setNotice("");
      setDraftActionError(null);
      openDraft(draftId, {
        replacesSubmissionId,
        returnedBy: returnedBy ?? null,
        initialTitle: draftDoc.state.global.invoiceNo.trim() || null,
      });
      focusContentHeading();
    },
    [draftLinks, privateWs.drafts, handleCreateDraft, openDraft],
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
      // D12: the notice appears on the screen this user lands on. Only the
      // assigned administrator continues setup; anyone else is told who will.
      setNotice(
        input.admin.address.toLowerCase() === address
          ? `Administrator assigned for ${input.name}. Now add your team and activate Billing.`
          : `Administrator assigned for ${input.name}. ${input.admin.name} can now sign in to add the team and activate Billing.`,
      );
      focusContentHeading();
    },
    [billingWs, address],
  );

  const handleActivated = useCallback((message: string) => {
    setNotice(message);
    focusContentHeading();
  }, []);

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

  const handleSetBillingDetails = useCallback(
    async (revision: number, billingDetails: OrganizationBillingDetails) => {
      const result = await billingWs.runCommand({
        type: "setBillingDetails",
        revision,
        billingDetails,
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
            "The change history cannot be shown right now. Try again later, or ask whoever looks after your workspace.",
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
          console.error("Couldn't link the draft to its submission:", error);
          linkProblem = " We couldn't link your private draft to it.";
          if (error instanceof Error && isPlain(error.message))
            linkProblem += ` ${error.message}`;
        }
        setDetailState({
          submissionId: submission.id,
          detail: submission,
          scope: detailScope,
          loading: false,
          error: null,
          errorCode: null,
        });
        openRouteItem({ kind: "submission", submissionId: submission.id });
        setNotice(
          result.data.duplicate
            ? `${submission.invoiceNo} was already submitted; showing the published invoice.${linkProblem}`
            : `${submission.invoiceNo} submitted to ${billingWs.workspace?.organization?.name || "the organization"} for review.${linkProblem}`,
        );
      } else {
        navigateTo({ ...route, open: null });
        setNotice("Invoice submitted for review.");
      }
      focusContentHeading();
    },
    [
      billingWs,
      recordSubmission,
      detailScope,
      openRouteItem,
      navigateTo,
      route,
    ],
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

  // D7: the top-bar sync state follows the real connection and errors.
  const sync = useSyncIndicator({
    sourceLabel: privateWs.sourceLabel,
    privateError: privateWs.error,
    personalDriveId: privateWs.personalDriveId ?? null,
    personalDriveDown: privateWs.personalDriveDown,
    billingError: billingWs.error,
    billingCachedAt: billingWs.workspace ? billingWs.lastRefreshedAt : null,
    usesOrganizationData: viewModel?.hasFinanceAccess ?? false,
  });

  // D2: the agent conversation is cleared when the exact roles or the
  // private storage connection change, not only the scope label.
  const chatScopeKey = JSON.stringify([
    address,
    driveId,
    billingWs.endpointUrl,
    viewModel?.mode,
    scopeLabel,
    [...(billingWs.workspace?.me.roles ?? [])].sort(),
    viewModel?.isFormerMember ?? false,
    privateWs.sourceLabel,
    privateWs.personalDriveId ?? null,
    privateWs.error,
  ]);
  const agentRoles = {
    isContributor: viewModel?.isContributor ?? false,
    isReviewer: viewModel?.isReviewer ?? false,
    isPayments: viewModel?.isPayments ?? false,
    isFormerMember: viewModel?.isFormerMember ?? false,
  };

  // B4: sign-in and offline notices show above every view inside the shell.
  const billingError = billingWs.error;
  const billingBanner = billingError ? (
    <div
      className="bl-callout"
      role="alert"
      data-tone={billingError.code === "UNAUTHENTICATED" ? "amber" : "red"}
    >
      <ShieldAlert aria-hidden="true" />
      <div className="bl-between" style={{ flex: 1 }}>
        <span>
          {billingError.message}
          {billingError.code === "UNAVAILABLE" &&
          billingWs.workspace &&
          billingWs.lastRefreshedAt
            ? ` Showing what was loaded at ${new Date(billingWs.lastRefreshedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`
            : ""}
        </span>
        <div className="bl-row">
          {billingError.code === "UNAUTHENTICATED" ? (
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
  ) : null;

  // D12: a setup result shown on the Settings screen an administrator lands on.
  const settingsNotice = (
    <div role="status" aria-live="polite" className="bl-settings-narrow">
      {notice ? (
        <div className="bl-callout" data-tone="green">
          <CircleCheck aria-hidden="true" />
          {notice}
        </div>
      ) : null}
    </div>
  );

  // A10: Escape on a read-only invoice closes it, unless a field or dialog
  // is in use; focus returns to the row that opened it.
  const handleReadOnlyKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (isTypingTarget(event.target)) return;
    if (hasOpenFormOrDialog(event.currentTarget)) return;
    event.preventDefault();
    handleCloseItem();
  };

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

  function renderSubmission() {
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
        onOpenSubmission={handleFollowSubmission}
        onStartCorrectionDraft={
          viewModel?.canCreateDraft ? handleStartCorrection : undefined
        }
        hasLinkedDraft={linkedCorrectionDraftId !== null}
      />
    );
  }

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
            Checking your sign-in and what you can open.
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
          key={openItem.draftId}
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
          onOpenSubmission={handleFollowSubmission}
          onSubmitDraft={handleSubmitDraft}
        />
      );
    }

    // 3. Open published submission detail wrapped in Billing page shell
    if (!privateOnly && openItem?.kind === "submission") {
      return (
        <div
          className="bl-readonly-item"
          style={{ display: "contents" }}
          onKeyDown={handleReadOnlyKeyDown}
        >
          {renderSubmission()}
        </div>
      );
    }

    // 4. Settings page (always reachable, includes Private workspace + Admin Access + Org info)
    if (currentPage === "Settings") {
      return (
        <>
          {settingsNotice}
          <SettingsView
            workspace={billingWs.workspace}
            address={address}
            displayName={displayName}
            endpointUrl={billingWs.endpointUrl}
            refreshing={billingWs.refreshing}
            privateSettings={privateWs.settings}
            onCommitDirectory={handleCommitDirectory}
            onSetPolicies={handleSetPolicies}
            onSetBillingDetails={handleSetBillingDetails}
            onRequestPolicyOff={handleRequestPolicyOff}
            onConfirmPolicyOff={handleConfirmPolicyOff}
            onCancelPolicyOff={handleCancelPolicyOff}
            onLoadDirectoryHistory={handleLoadDirectoryHistory}
            onRefresh={() => billingWs.refresh()}
            routeTab={route.settingsTab}
            routeAccessTab={route.settingsAccessTab}
            onSettingsTabChange={handleSettingsTabChange}
          />
        </>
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
          setupNotice={notice}
          onActivated={handleActivated}
        />
      );
    }

    // 7. Admin-only in active mode (sees NO invoices; redirect cleanly to Settings)
    if (viewModel?.mode === "active" && !viewModel.canViewInvoices) {
      return (
        <>
          {settingsNotice}
          <SettingsView
            workspace={billingWs.workspace}
            address={address}
            displayName={displayName}
            endpointUrl={billingWs.endpointUrl}
            refreshing={billingWs.refreshing}
            privateSettings={privateWs.settings}
            onCommitDirectory={handleCommitDirectory}
            onSetPolicies={handleSetPolicies}
            onSetBillingDetails={handleSetBillingDetails}
            onRequestPolicyOff={handleRequestPolicyOff}
            onConfirmPolicyOff={handleConfirmPolicyOff}
            onCancelPolicyOff={handleCancelPolicyOff}
            onLoadDirectoryHistory={handleLoadDirectoryHistory}
            onRefresh={() => billingWs.refresh()}
            routeTab={route.settingsTab}
            routeAccessTab={route.settingsAccessTab}
            onSettingsTabChange={handleSettingsTabChange}
          />
        </>
      );
    }

    // 8. Invoice register (active contributor/finance OR private drafts fallback on no-access/pending-setup/error)
    return (
      <>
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

        <InvoiceRegister
          key={currentPage}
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
          paidEntries={collections.paidEntries}
          reviewTab={reviewTab}
          onReviewTabChange={handleReviewTabChange}
          paymentsTab={paymentsTab}
          onPaymentsTabChange={handlePaymentsTabChange}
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
          onDeleteDraft={
            currentPage === "My invoices" || currentPage === "Drafts"
              ? handleDeleteDraft
              : undefined
          }
          financeQueues={{
            review: viewModel?.isReviewer ?? false,
            payments: viewModel?.isPayments ?? false,
          }}
          restoreFocusKey={returnFocusKey}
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
      sync={sync}
      scopeLabel={scopeLabel}
      chatScopeKey={chatScopeKey}
      agentRoles={agentRoles}
      agent={{
        account: address,
        unsubmitted: new Set(
          collections.allVisibleEntries
            .filter((entry) => entry.kind === "draft")
            .map((entry) => entry.id),
        ),
        billing: billingWs,
        space: privateWs,
        submit: handleSubmitDraft,
      }}
      banner={
        billingBanner || draftActionError ? (
          <>
            {billingBanner}
            {draftActionError ? (
              <DraftActionError message={draftActionError} />
            ) : null}
          </>
        ) : null
      }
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

/** Billing's own icon: a synced drive may have none (useBillingDriveIcon). */
const BILLING_INSTALL = {
  appId: "billing",
  details: { icon: () => Promise.resolve(BILLING_DRIVE_ICON) },
};

/** Editor component for the Billing Drive App */
export default function Editor(props: EditorProps) {
  useSetPHAppConfig(editorConfig);
  useBillingDriveIcon(props.document);
  // The browser installs this app under its own name and icon, not as Connect.
  useEffect(() => startDriveAppInstall(BILLING_INSTALL), []);
  const auth = useRenownAuthAsync();
  const signInProblem = useMemo(
    () => (auth.error ? plainError(auth.error, "sign you in") : null),
    [auth.error],
  );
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
            Your private drafts and your organization&apos;s invoices open once
            you are signed in.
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
              <p className="bl-note">You need a Renown account</p>
            </div>
          </div>
          <p>
            Sign in with your Renown wallet to view your private drafts and
            organization invoices. What you see depends on the account you sign
            in with.
          </p>
          {signInProblem ? (
            <div className="bl-callout" role="alert" data-tone="red">
              <AlertCircle aria-hidden="true" />
              {signInProblem}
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
