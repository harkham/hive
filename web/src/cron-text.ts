// Une expression cron dite en français (« 0 8 * * 1,4 » → « Le lundi et le jeudi à 8 h ») pour les cas courants ; les
// autres restent telles quelles. Sans rien du navigateur : testé avec node (test/cron-text.test.ts).

const DAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];

const time = (minute: string, hour: string) => `${Number(hour)} h${minute === '0' || minute === '00' ? '' : ` ${minute.padStart(2, '0')}`}`;

/** « lundi et le jeudi », « lundi, le mercredi et le vendredi », « du lundi au vendredi » ; null si le champ est inhabituel. */
function days(field: string): string | null {
  if (field === '1-5') return null; // dit « en semaine » plus haut
  const range = field.match(/^([0-7])-([0-7])$/);
  if (range) return `du ${DAYS[Number(range[1]) % 7]} au ${DAYS[Number(range[2]) % 7]}`;
  if (!/^[0-7](,[0-7])*$/.test(field)) return null;
  const names = field.split(',').map((d, i) => `${i === 0 ? '' : 'le '}${DAYS[Number(d) % 7]!}`);
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} et ${names.at(-1)}`;
}

export function describeCron(expression: string): string {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return expression;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields as [string, string, string, string, string];
  const fixedTime = /^\d{1,2}$/.test(minute) && /^\d{1,2}$/.test(hour);
  const every = minute.match(/^\*\/(\d+)$/);

  if (month !== '*') return expression;
  if (every && dayOfMonth === '*' && dayOfWeek === '*') {
    const span = hour.match(/^(\d{1,2})-(\d{1,2})$/);
    if (hour === '*') return `Toutes les ${every[1]} minutes`;
    if (span) return `Toutes les ${every[1]} minutes, de ${Number(span[1])} h à ${Number(span[2])} h`;
    return expression;
  }
  if (/^\d{1,2}$/.test(minute) && hour === '*' && dayOfMonth === '*' && dayOfWeek === '*') return 'Toutes les heures';
  if (!fixedTime) return expression;
  const at = time(minute, hour);
  if (dayOfMonth === '*' && dayOfWeek === '*') return `Tous les jours à ${at}`;
  if (dayOfMonth === '*' && dayOfWeek === '1-5') return `En semaine à ${at}`;
  if (dayOfMonth === '*') {
    const named = days(dayOfWeek);
    return named ? `${named.startsWith('du ') ? 'Du' + named.slice(2) : `Le ${named}`} à ${at}` : expression;
  }
  if (/^\d{1,2}$/.test(dayOfMonth) && dayOfWeek === '*') return `Le ${dayOfMonth === '1' ? '1er' : Number(dayOfMonth)} du mois à ${at}`;
  return expression;
}
