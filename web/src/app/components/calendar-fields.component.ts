import { CommonModule } from "@angular/common";
import { Component, Input } from "@angular/core";
import { FormsModule } from "@angular/forms";
import type { CalendarFields } from "../services/api.service";

@Component({
  selector: "mc-calendar-fields",
  standalone: true,
  imports: [CommonModule, FormsModule],
  styles: [`
    :host, .fields, .fields label { display: grid; gap: 8px; min-width: 0; }
    .fields input { width: 100%; padding: 9px; border: 1px solid #94a3b8; border-radius: 6px; }
  `],
  template: `
    <label><input type="checkbox" [(ngModel)]="fields.publishScheduledEvent" /> Publish to the Discord calendar</label>
    <strong *ngIf="linked && !fields.publishScheduledEvent" role="alert">Saving with publishing off will cancel or complete the linked Discord event.</strong>
    <div class="fields" *ngIf="fields.publishScheduledEvent">
      <small>Set an event start time above. Creating an event requires Create Events or Manage Events. Linking an existing ID requires Manage Events.</small>
      <label>External location<input required maxlength="100" [(ngModel)]="fields.scheduledEventLocation" /></label>
      <label>Duration in minutes<input type="number" min="1" max="10080" required [(ngModel)]="fields.durationMinutes" /></label>
      <label>{{ linked ? "Linked Discord event ID" : "Discord event ID (leave blank to create)" }}<input [readonly]="linked" inputmode="numeric" [(ngModel)]="fields.scheduledEventId" /></label>
    </div>
  `,
})
export class CalendarFieldsComponent {
  @Input() linked = false;
  @Input({ required: true }) fields!: CalendarFields;
}
