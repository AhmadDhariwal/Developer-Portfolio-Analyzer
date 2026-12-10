import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';

/**
 * Modular slide-over drawer displaying individual recruiter pipeline metrics
 * and interactive team assignment controls.
 */
@Component({
  selector: 'app-sa-recruiter-analytics-drawer',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    @if (open) {
      <div class="sa-drawer" aria-live="polite">
        <div class="sa-drawer__backdrop" aria-hidden="true" (click)="close.emit()"></div>
        <aside
          class="sa-drawer__sheet"
          role="dialog"
          aria-modal="true"
          aria-label="Recruiter analytics and team assignments"
        >
          <header class="sa-drawer__head">
            <div>
              <h2>{{ recruiter?.name || 'Recruiter analytics' }}</h2>
              <p>{{ recruiter?.email || 'Performance snapshot' }}</p>
            </div>
            <button type="button" class="ghost" (click)="close.emit()">Close</button>
          </header>

          @if (loading) {
            <div class="sa-drawer__state" role="status">Loading analytics…</div>
          } @else if (error) {
            <div class="sa-drawer__error" role="alert">{{ error }}</div>
          } @else {
            <div class="sa-drawer__cards">
              <div class="sa-drawer__card">
                <span>Total candidates</span>
                <strong>{{ data?.totalCandidatesAnalyzed ?? 0 }}</strong>
              </div>
              <div class="sa-drawer__card">
                <span>Matches</span>
                <strong>{{ data?.matchesGenerated ?? 0 }}</strong>
              </div>
              <div class="sa-drawer__card">
                <span>Job closure rate</span>
                <strong>{{ closureRate === null ? 'No jobs' : closureRate + '%' }}</strong>
              </div>
              <div class="sa-drawer__card">
                <span>Activity score</span>
                <strong>{{ data?.activityScore ?? 0 }}</strong>
              </div>
            </div>

            <div class="sa-drawer__assign">
              <label class="sa-drawer__field">
                <span>Assign active team</span>
                <select
                  [ngModel]="selectedTeamId"
                  (ngModelChange)="selectedTeamIdChange.emit($event)"
                >
                  <option value="">Select team to assign</option>
                  @for (team of assignmentTeams; track team._id) {
                    <option [value]="team._id">{{ team.name }}</option>
                  }
                </select>
              </label>
              <button
                type="button"
                class="primary"
                [disabled]="busy || !recruiter?._id || !selectedTeamId"
                (click)="assignTeam.emit()"
              >
                Assign team
              </button>
            </div>

            @if (recruiter?.assignedTeams?.length) {
              <div class="sa-drawer__teams">
                <span class="sa-drawer__section-label">Assigned teams</span>
                <div class="sa-drawer__team-list">
                  @for (team of recruiter.assignedTeams; track team._id) {
                    <div class="sa-drawer__team">
                      <span>{{ team.name }}</span>
                      <button
                        type="button"
                        class="ghost sm"
                        [disabled]="busy"
                        (click)="removeTeam.emit(team._id)"
                      >
                        Remove
                      </button>
                    </div>
                  }
                </div>
              </div>
            }

            <div class="sa-drawer__chart" aria-label="Recruiter score comparison">
              <div class="sa-drawer__bar-row">
                <span>Activity</span>
                <div class="sa-drawer__track">
                  <div
                    class="sa-drawer__fill sa-drawer__fill--primary"
                    [style.width.%]="barWidth(data?.activityScore ?? 0)"
                  ></div>
                </div>
              </div>
              <div class="sa-drawer__bar-row">
                <span>Job closure rate</span>
                <div class="sa-drawer__track">
                  <div
                    class="sa-drawer__fill sa-drawer__fill--success"
                    [style.width.%]="barWidth(closureRate ?? 0)"
                  ></div>
                </div>
              </div>
              <div class="sa-drawer__bar-row">
                <span>Matches</span>
                <div class="sa-drawer__track">
                  <div
                    class="sa-drawer__fill sa-drawer__fill--info"
                    [style.width.%]="barWidth(data?.matchesGenerated ?? 0, 10)"
                  ></div>
                </div>
              </div>
            </div>
          }
        </aside>
      </div>
    }
  `,
  styles: [
    `
      @use '../../shared/_super-admin-ui' as sa;

      .sa-drawer {
        position: fixed;
        inset: 0;
        z-index: 95;
        display: flex;
        justify-content: flex-end;
      }

      .sa-drawer__backdrop {
        position: fixed;
        inset: 0;
        background: rgba(2, 6, 23, 0.52);
        backdrop-filter: blur(4px);
      }

      .sa-drawer__sheet {
        position: relative;
        z-index: 1;
        width: min(460px, 100vw);
        height: 100dvh;
        overflow-y: auto;
        padding: 20px;
        background: var(--surface-drawer, var(--surface-card));
        border-left: 1px solid var(--border-color);
        box-shadow: var(--shadow-lg);
        display: grid;
        align-content: start;
        gap: 18px;
        font-family: var(--dev-font, var(--font-sans));
        font-variant-numeric: tabular-nums;
      }

      .sa-drawer__head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        padding-bottom: 14px;
        border-bottom: 1px solid var(--border-color);

        h2 {
          margin: 0;
          font-family: var(--dev-font, var(--font-heading));
          font-size: 1.1875rem;
          font-weight: 700;
          letter-spacing: -0.02em;
          color: var(--text-primary);
        }

        p {
          margin: 3px 0 0;
          font-size: 0.82rem;
          color: var(--text-secondary);
        }
      }

      .sa-drawer__state {
        @include sa.card-surface(16px);
        color: var(--text-secondary);
        font-size: 0.875rem;
      }

      .sa-drawer__error {
        @include sa.alert-banner(danger);
      }

      .sa-drawer__cards {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 12px;
      }

      .sa-drawer__card {
        @include sa.card-surface(14px);
        display: grid;
        gap: 4px;

        span {
          font-size: 0.7rem;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          color: var(--text-muted);
        }

        strong {
          font-size: 1.35rem;
          font-weight: 800;
          color: var(--text-primary);
        }
      }

      .sa-drawer__assign {
        @include sa.card-surface(14px);
        display: grid;
        gap: 10px;
      }

      .sa-drawer__field {
        display: grid;
        gap: 6px;

        span {
          @include sa.field-label;
        }

        select {
          @include sa.field-control;
        }
      }

      .sa-drawer__section-label {
        @include sa.field-label;
        margin-bottom: 6px;
      }

      .sa-drawer__team-list {
        display: grid;
        gap: 8px;
      }

      .sa-drawer__team {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 10px 12px;
        border-radius: 8px;
        border: 1px solid var(--border-color);
        background: var(--surface-secondary);
        font-size: 0.85rem;
        font-weight: 600;
        color: var(--text-primary);
      }

      .sa-drawer__chart {
        @include sa.card-surface(14px);
        display: grid;
        gap: 12px;
      }

      .sa-drawer__bar-row {
        display: grid;
        gap: 5px;
        font-size: 0.78rem;
        font-weight: 600;
        color: var(--text-secondary);
      }

      .sa-drawer__track {
        height: 8px;
        border-radius: 999px;
        background: var(--surface-secondary);
        border: 1px solid var(--border-subtle, var(--border-color));
        overflow: hidden;
      }

      .sa-drawer__fill {
        height: 100%;
        border-radius: 999px;
        transition: width 220ms ease;

        &--primary {
          background: var(--color-primary);
        }

        &--success {
          background: var(--color-success);
        }

        &--info {
          background: var(--color-info);
        }
      }

      button.primary {
        @include sa.btn-primary;
      }

      button.ghost {
        @include sa.btn-ghost;
      }

      button.sm {
        @include sa.btn-sm;
      }

      @media (max-width: 768px) {
        .sa-drawer__sheet {
          padding: 16px;
        }

        .sa-drawer__cards {
          grid-template-columns: 1fr;
        }

        .sa-drawer__head button.ghost,
        button.primary {
          min-height: 44px;
        }
      }
    `,
  ],
})
export class SaRecruiterAnalyticsDrawerComponent {
  @Input() open = false;
  @Input() loading = false;
  @Input() error = '';
  @Input() busy = false;
  @Input() recruiter: any = null;
  @Input() data: any = null;
  @Input() assignmentTeams: any[] = [];
  @Input() selectedTeamId = '';

  @Output() selectedTeamIdChange = new EventEmitter<string>();
  @Output() close = new EventEmitter<void>();
  @Output() assignTeam = new EventEmitter<void>();
  @Output() removeTeam = new EventEmitter<string>();

  get closureRate(): number | null {
    return this.data?.reporting
      ? this.data.reporting.jobs.closureRate
      : (this.data?.hiringRate ?? 0);
  }

  barWidth(value: number, multiplier = 1): number {
    return Math.max(6, Math.min(100, Number(value || 0) * multiplier));
  }
}
