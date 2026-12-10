import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { SeoService } from '../../core/services/seo.service';
import { SITE_URL } from '../../core/config/app.constants';
import { EVENT, PERFORMERS, TICKETS, UPCOMING_PERFORMERS } from '../../core/content/site-content';
import { HeroSectionComponent } from './sections/hero.section';
import { IntroSectionComponent } from './sections/intro.section';
// import { EncounterSectionComponent } from './sections/encounter.section';
import { DateMomentSectionComponent } from './sections/date-moment.section';
import { WhySretenjeSectionComponent } from './sections/why-sretenje.section';
import { WhyBallSectionComponent } from './sections/why-ball.section';
import { ProgramPreviewSectionComponent } from './sections/program-preview.section';
import { VenueSectionComponent } from './sections/venue.section';
import { DressCodeSectionComponent } from './sections/dress-code.section';
import { TicketsSectionComponent } from './sections/tickets.section';
import { OrganizerSectionComponent } from './sections/organizer.section';
// Partneri su sakriveni dok ih ne bude.
// import { PartnersSectionComponent } from './sections/partners.section';
import { PerformersSectionComponent } from './sections/performers.section';

@Component({
  selector: 'app-home-page',
  imports: [
    HeroSectionComponent,
    IntroSectionComponent,
    DateMomentSectionComponent,
    WhySretenjeSectionComponent,
    WhyBallSectionComponent,
    ProgramPreviewSectionComponent,
    PerformersSectionComponent,
    VenueSectionComponent,
    DressCodeSectionComponent,
    TicketsSectionComponent,
    OrganizerSectionComponent,
  ],
  template: `
    <app-hero-section />
    <app-intro-section />
    <!-- Susret („Kultura koja spaja") — sakriveno, nije u dogovorenom redosledu:
    <app-encounter-section /> -->
    <app-date-moment-section [startsAt]="event.startsAt" />
    <app-why-sretenje-section />
    <app-why-ball-section />
    <app-performers-section />
    <app-venue-section />
    <app-program-preview-section />
    <app-dress-code-section />
    <app-tickets-section />
    <app-organizer-section />
    <!-- Partneri — sakriveno dok ih ne bude:
    <app-partners-section /> -->
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomePage {
  protected readonly event = EVENT;

  constructor() {
    const seo = inject(SeoService);
    const e = EVENT;
    seo.set({
      title: $localize`Sretenjski bal 2027 — Narodni dom Maribor, 13. februar`,
      description: $localize`Sretenjski bal, 13. februara 2027. u Mariboru. Kulturno-muzičko veče i početak jedne nove tradicije. Kultura koja spaja.`,
      path: '/',
    });
    seo.setJsonLd('ld-event', {
      '@context': 'https://schema.org',
      '@type': 'Event',
      name: `${e.title} ${e.year}`,
      description: $localize`Svečani bal sa večerom, kulturno-umetničkim programom i koncertom grupe Galija u Narodnom domu Maribor.`,
      startDate: e.startsAt,
      endDate: e.endsAt,
      eventStatus: 'https://schema.org/EventScheduled',
      eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
      image: [`${SITE_URL}/brand/og-image.jpg`],
      location: {
        '@type': 'Place',
        name: e.venueName ?? e.city,
        address: {
          '@type': 'PostalAddress',
          streetAddress: e.venueAddress ?? undefined,
          addressLocality: e.city,
          addressCountry: 'SI',
        },
      },
      organizer: { '@type': 'Organization', name: 'Kulturni centar Sretenje', url: SITE_URL },
      // Grupe (wide: true i oni koji čekaju fotografije) su PerformingGroup, pojedinci Person.
      performer: [
        ...PERFORMERS.filter((p) => p.name).map((p) => ({
          '@type': p.wide ? 'PerformingGroup' : 'Person',
          name: p.name,
        })),
        ...UPCOMING_PERFORMERS.map((name) => ({ '@type': 'PerformingGroup', name })),
      ],
      offers: TICKETS.filter((t) => t.priceCents > 0).map((t) => ({
        '@type': 'Offer',
        name: t.name,
        url: `${SITE_URL}/karte`,
        price: (t.priceCents / 100).toFixed(2),
        priceCurrency: 'EUR',
        availability:
          t.soldOut || e.salesStatus === 'SOLD_OUT'
            ? 'https://schema.org/SoldOut'
            : e.salesStatus === 'OPEN'
              ? 'https://schema.org/InStock'
              : 'https://schema.org/PreOrder',
      })),
    });
  }
}
