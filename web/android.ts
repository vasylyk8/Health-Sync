import { setUpWaitlist } from './waitlist';
import { countVisit } from './site';

setUpWaitlist(document.querySelector<HTMLElement>('#android-path')!, 'android_page', null);
countVisit('android');
