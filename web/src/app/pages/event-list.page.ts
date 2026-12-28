import { CommonModule } from "@angular/common";
import { ChangeDetectorRef, Component, OnDestroy, OnInit, ViewChild } from "@angular/core";
import { ActivatedRoute, Router } from "@angular/router";
import { IonContent } from "@ionic/angular/standalone";
import { Subscription } from "rxjs";
import { AppMenuComponent } from "../components/app-menu.component";
import { EventTabsComponent } from "../components/event-tabs.component";
import { SiteFooterComponent } from "../components/site-footer.component";
import { type EventSummary } from "../services/api.service";
import { browserTimeZoneLabel } from "../utils/event-time";
import { DateTime24Pipe } from "../utils/date-time-24.pipe";
import { lootCountdown } from "../utils/loot-countdown";

type PastScope = "mine" | "organized" | "all" | "archived";

@Component({
  selector: "app-event-list-page",
  standalone: true,
  imports: [CommonModule, DateTime24Pipe, IonContent, AppMenuComponent, EventTabsComponent, SiteFooterComponent],
  templateUrl: "./event-list.page.html",
  styleUrls: ["./event-list.page.scss"],
})
export class EventListPage implements OnInit, OnDestroy {
  readonly timeZoneLabel = browserTimeZoneLabel();
  @ViewChild(IonContent) private content?: IonContent;
  mode: "active" | "past" = "active";
  readonly filters = [
    { scope: "mine", label: "My Events", empty: "No past events you organized or participated in on this server." },
    { scope: "organized", label: "Organized by Me", empty: "You haven’t organized any past events on this server." },
    { scope: "all", label: "All Server Events", empty: "No past events for this server." },
    { scope: "archived", label: "Deleted Events", empty: "No deleted events for this server." },
  ] as const;
  filter: (typeof this.filters)[number] = this.filters[0];
  loading = false;
  canViewArchive = false;
  archiveBusy = false;
  get visibleFilters() { return this.filters.filter(item => item.scope !== "archived" || this.canViewArchive); }
  private request?: AbortController;
  events: EventSummary[] = [];
  expandedEventIds = new Set<string>();
  highlightedEventId = "";
  copiedEventId = "";
  error = "";
  private routeSubscription?: Subscription;
  private stream?: EventSource;
  private copiedTimeoutId?: number;
  private restoreListPosition = true;
  private countdownTimer?: ReturnType<typeof setInterval>;
  private countdownNow = Date.now();

  constructor(
    private readonly route: ActivatedRoute,
    private readonly router: Router,
    private readonly changeDetector: ChangeDetectorRef,
  ) {}

  ngOnInit() {
    this.routeSubscription = this.route.data.subscribe((data) => {
      this.mode = data["mode"] === "past" ? "past" : "active";
      if (this.mode === "past" && this.getSessionValue("muster-event-return-highlight")) {
        const scope = this.getSessionValue("muster-past-return-scope");
        this.filter = this.filters.find(item => item.scope === scope) ?? this.filters[0];
      }
      this.restoreListState();
      void this.loadEvents();
      this.syncEventStream();
    });
  }

  ionViewDidEnter() {
    this.stopCountdown();
    this.countdownNow = Date.now();
    if (this.mode !== "past") return;
    this.countdownTimer = setInterval(() => {
      this.countdownNow = Date.now();
      if (this.events.some(event => event.raffles[0]?.status === "OPEN" && event.raffles[0].endsAt)) {
        this.refreshView();
      }
    }, 1000);
  }

  ionViewWillLeave() {
    this.stopCountdown();
  }

  private stopCountdown() {
    if (this.countdownTimer !== undefined) clearInterval(this.countdownTimer);
    this.countdownTimer = undefined;
  }

  lootCountdownLabel(event: EventSummary) {
    return lootCountdown(event.raffles[0], this.countdownNow);
  }

  ngOnDestroy() {
    this.stopCountdown();
    this.request?.abort();
    this.routeSubscription?.unsubscribe();
    this.stream?.close();
    if (this.copiedTimeoutId) window.clearTimeout(this.copiedTimeoutId);
  }

  selectScope(scope: PastScope) {
    const filter = this.filters.find(item => item.scope === scope);
    if (!filter || (filter === this.filter && !this.error)) return;
    this.filter = filter;
    this.events = [];
    this.restoreListPosition = false;
    void this.loadEvents();
  }

  async loadEvents() {
    this.request?.abort();
    this.request = new AbortController();
    const { signal } = this.request;
    this.loading = true;
    this.error = "";
    this.refreshView();

    try {
      const url = this.mode === "active" ? "/api/events?status=OPEN" : `/api/events?status=CLOSED&scope=${this.filter.scope}`;
      const response = await fetch(url, { credentials: "same-origin", signal });
      const body = (await response.json().catch(() => undefined)) as EventSummary[] | { error?: string } | undefined;

      if (signal.aborted) return;
      this.canViewArchive = response.headers.get("x-mc-can-view-archive") === "true";
      if (this.filter.scope === "archived" && !this.canViewArchive) {
        this.filter = this.filters[0];
        void this.loadEvents();
        return;
      }
      if (!response.ok || !Array.isArray(body)) {
        this.events = [];
        this.error =
          body && !Array.isArray(body) && body.error
            ? body.error
            : this.mode === "active"
              ? "Could not load active events."
              : "Could not load past events.";
        return;
      }

      this.events = body;
    } catch (error) {
      if (signal.aborted) return;
      this.events = [];
      this.error =
        error instanceof Error
          ? error.message
          : this.mode === "active"
            ? "Could not load active events."
            : "Could not load past events.";
    } finally {
      if (!signal.aborted) {
        this.loading = false;
        this.refreshView();
        void this.restoreScrollPosition(signal);
      }
    }
  }

  async archiveEvent(event: EventSummary, restore = false) {
    if (this.archiveBusy || (restore ? !this.canViewArchive : !event.canArchive)) return;
    const confirmed = window.confirm(restore
      ? "Restore this event to the normal Past Events lists?"
      : "Delete this event? It will be removed from all normal event lists. Only System Admin can recover it for 30 days; after that its records are permanently deleted.");
    if (!confirmed) return;
    this.archiveBusy = true;
    this.error = "";
    this.refreshView();
    try {
      const response = await fetch("/api/events/" + encodeURIComponent(event.id) + (restore ? "/restore" : "/archive"), {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      const body = await response.json().catch(() => undefined);
      if (!response.ok) throw new Error(body?.error || "Could not update the deleted event.");
      await this.loadEvents();
    } catch (error) { this.error = error instanceof Error ? error.message : "Could not update the deleted event."; }
    finally { this.archiveBusy = false; this.refreshView(); }
  }

  toggleEvent(eventId: string) {
    if (this.expandedEventIds.has(eventId)) {
      this.expandedEventIds.delete(eventId);
    } else {
      this.expandedEventIds.add(eventId);
    }

    this.saveExpandedState();
    this.refreshView();
  }

  isExpanded(eventId: string) {
    return this.expandedEventIds.has(eventId);
  }

  activityGroups(event: EventSummary, kind: "FLEET" | "GROUND") {
    return event.groups.filter((group) => group.kind === kind);
  }

  slotsForGroup(event: EventSummary, groupId: string) {
    return event.slots.filter((slot) => slot.groupId === groupId);
  }

  filledSlots(event: EventSummary, kind: "FLEET" | "GROUND") {
    const groupIds = new Set(this.activityGroups(event, kind).map((group) => group.id));
    return event.slots
      .filter((slot) => slot.groupId && groupIds.has(slot.groupId))
      .reduce((total, slot) => total + slot.assignments.length, 0);
  }

  openRoleSlots(event: EventSummary, kind: "FLEET" | "GROUND") {
    const groupIds = new Set(this.activityGroups(event, kind).map((group) => group.id));
    return event.slots
      .filter((slot) => slot.groupId && groupIds.has(slot.groupId))
      .reduce((total, slot) => total + Math.max(slot.capacity - slot.assignments.length, 0), 0);
  }

  groupFilledSlots(event: EventSummary, groupId: string) {
    return this.slotsForGroup(event, groupId).reduce((total, slot) => total + slot.assignments.length, 0);
  }

  groupOpenSlots(event: EventSummary, groupId: string) {
    return this.slotsForGroup(event, groupId)
      .reduce((total, slot) => total + Math.max(slot.capacity - slot.assignments.length, 0), 0);
  }

  fleetShipCount(event: EventSummary, groupId: string) {
    return new Set(this.slotsForGroup(event, groupId).map((slot) => slot.category)).size;
  }

  extraSlots(event: EventSummary) {
    return event.slots.filter((slot) => slot.assignmentGroup === "extra");
  }

  extraFilledSlots(event: EventSummary) {
    return this.extraSlots(event).reduce((total, slot) => total + slot.assignments.length, 0);
  }

  extraOpenSlots(event: EventSummary) {
    return this.extraSlots(event).reduce((total, slot) => total + Math.max(slot.capacity - slot.assignments.length, 0), 0);
  }

  async copyId(id: string) {
    if (!navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(id);
      this.copiedEventId = id;
      if (this.copiedTimeoutId) window.clearTimeout(this.copiedTimeoutId);
      this.copiedTimeoutId = window.setTimeout(() => {
        this.copiedEventId = "";
        this.refreshView();
      }, 1500);
      this.refreshView();
    } catch {
      // Leave the button active when the browser denies clipboard access.
    }
  }

  async openEvent(eventId: string, openLoot = false) {
    await this.saveScrollPosition();
    this.setSessionValue("muster-event-return-highlight", eventId);
    if (this.mode === "past") this.setSessionValue("muster-past-return-scope", this.filter.scope);
    await this.router.navigate(["/events", eventId], {
      queryParams: {
        from: this.mode === "past" ? "past-events" : "active-events",
        loot: openLoot ? "1" : undefined,
      },
    });
  }

  private syncEventStream() {
    this.stream?.close();
    this.stream = undefined;


    this.stream = new EventSource("/api/events/stream");
    this.stream.addEventListener("events-changed", () => {
      void this.loadEvents();
    });
  }

  private refreshView() {
    this.changeDetector.detectChanges();
  }

  private stateKey(name: string) {
    return `muster-event-list:${this.mode}:${name}`;
  }

  private restoreListState() {
    const expanded = this.getSessionValue(this.stateKey("expanded"));
    this.expandedEventIds = new Set(expanded ? expanded.split(",").filter(Boolean) : []);
    this.highlightedEventId = this.getSessionValue("muster-event-return-highlight");
    if (this.highlightedEventId) {
      sessionStorage.removeItem("muster-event-return-highlight");
      window.setTimeout(() => {
        this.highlightedEventId = "";
        this.refreshView();
      }, 3000);
    }
    this.restoreListPosition = true;
  }

  private saveExpandedState() {
    this.setSessionValue(this.stateKey("expanded"), [...this.expandedEventIds].join(","));
  }

  private async saveScrollPosition() {
    const scrollElement = await this.content?.getScrollElement();
    if (scrollElement) {
      this.setSessionValue(this.stateKey("scroll"), String(scrollElement.scrollTop));
    }
  }

  private async restoreScrollPosition(signal: AbortSignal) {
    if (!this.restoreListPosition || !this.content) {
      return;
    }
    this.restoreListPosition = false;
    const savedPosition = Number(this.getSessionValue(this.stateKey("scroll")) || 0);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (!signal.aborted) await this.content.scrollToPoint(0, savedPosition, 0);
  }

  private getSessionValue(key: string) {
    try {
      return sessionStorage.getItem(key) ?? "";
    } catch {
      return "";
    }
  }

  private setSessionValue(key: string, value: string) {
    try {
      sessionStorage.setItem(key, value);
    } catch {
      // Browsing remains functional if storage is unavailable.
    }
  }
}
