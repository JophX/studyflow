import { CalendarItem, DeliverableCategory } from '../types';

export interface SmartDeadlineOption {
  id: string;
  label: string;
  description: string;
  targetDateTimeIso: string;
  targetDate: string;
  targetTime: string;
  linkedEventId?: string;
  linkedEventTitle?: string;
  badgeType: 'today' | 'lecture' | 'exercise' | 'exam' | 'weekend';
  isRecommended?: boolean;
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function formatDateToIso(d: Date): { dateStr: string; timeStr: string; fullIso: string } {
  const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const timeStr = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const fullIso = `${dateStr}T${timeStr}:00`;
  return { dateStr, timeStr, fullIso };
}

function formatEventDisplayTime(isoStr: string): string {
  const d = new Date(isoStr);
  const now = new Date();
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow =
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate();

  const timeStr = `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  if (isToday) return `Today at ${timeStr}`;
  if (isTomorrow) return `Tomorrow at ${timeStr}`;

  const weekday = d.toLocaleDateString(undefined, { weekday: 'short' });
  const monthDay = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `${weekday}, ${monthDay} at ${timeStr}`;
}

export function getSmartDeadlineOptions(
  calendarItems: CalendarItem[],
  courseId: string,
  category: DeliverableCategory,
  now: Date = new Date()
): SmartDeadlineOption[] {
  const options: SmartDeadlineOption[] = [];
  const nowTime = now.getTime();

  // 1. End of Today (23:59:00)
  const todayEnd = new Date(now);
  todayEnd.setHours(23, 59, 0, 0);
  const todayFormatted = formatDateToIso(todayEnd);
  options.push({
    id: 'end-of-today',
    label: 'End of Today',
    description: 'Tonight at 23:59',
    targetDateTimeIso: todayFormatted.fullIso,
    targetDate: todayFormatted.dateStr,
    targetTime: '23:59',
    badgeType: 'today',
    isRecommended: false,
  });

  // 2. Tomorrow Evening (23:59:00)
  const tomorrowEnd = new Date(now);
  tomorrowEnd.setDate(tomorrowEnd.getDate() + 1);
  tomorrowEnd.setHours(23, 59, 0, 0);
  const tomorrowFormatted = formatDateToIso(tomorrowEnd);
  options.push({
    id: 'tomorrow-evening',
    label: 'Tomorrow Evening',
    description: 'Tomorrow at 23:59',
    targetDateTimeIso: tomorrowFormatted.fullIso,
    targetDate: tomorrowFormatted.dateStr,
    targetTime: '23:59',
    badgeType: 'today',
  });

  // 3. Before Next Lecture (course-aware)
  const courseLectures = calendarItems
    .filter((item) => {
      const isLec =
        item.category === 'lecture' ||
        item.title.toLowerCase().includes('lecture') ||
        item.title.toLowerCase().includes('föreläsning');
      return isLec && new Date(item.startTime).getTime() > nowTime;
    })
    .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());

  const nextCourseLecture =
    courseLectures.find((item) => item.courseId === courseId) || courseLectures[0];

  if (nextCourseLecture) {
    const lecDate = new Date(nextCourseLecture.startTime);
    const { dateStr, timeStr, fullIso } = formatDateToIso(lecDate);
    const timeDisplay = formatEventDisplayTime(nextCourseLecture.startTime);

    options.push({
      id: 'next-lecture',
      label: 'Before Next Lecture',
      description: `${nextCourseLecture.title} (${timeDisplay})`,
      targetDateTimeIso: fullIso,
      targetDate: dateStr,
      targetTime: timeStr,
      linkedEventId: nextCourseLecture.id,
      linkedEventTitle: nextCourseLecture.title,
      badgeType: 'lecture',
      isRecommended: category === 'reading',
    });
  }

  // 4. Before Next Exercise / Lab / Seminar (course-aware)
  const courseExercises = calendarItems
    .filter((item) => {
      const isEx =
        item.category === 'exercise' ||
        item.category === 'seminar' ||
        item.title.toLowerCase().includes('lab') ||
        item.title.toLowerCase().includes('övning') ||
        item.title.toLowerCase().includes('seminar');
      return isEx && new Date(item.startTime).getTime() > nowTime;
    })
    .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());

  const nextCourseExercise =
    courseExercises.find((item) => item.courseId === courseId) || courseExercises[0];

  if (nextCourseExercise) {
    const exDate = new Date(nextCourseExercise.startTime);
    const { dateStr, timeStr, fullIso } = formatDateToIso(exDate);
    const timeDisplay = formatEventDisplayTime(nextCourseExercise.startTime);

    options.push({
      id: 'next-exercise',
      label: 'Before Next Lab / Exercise',
      description: `${nextCourseExercise.title} (${timeDisplay})`,
      targetDateTimeIso: fullIso,
      targetDate: dateStr,
      targetTime: timeStr,
      linkedEventId: nextCourseExercise.id,
      linkedEventTitle: nextCourseExercise.title,
      badgeType: 'exercise',
      isRecommended: category === 'exercise',
    });
  }

  // 5. Before Upcoming Exam (course-aware)
  const courseExams = calendarItems
    .filter((item) => {
      const isExam =
        item.category === 'exam' ||
        item.title.toLowerCase().includes('tenta') ||
        item.title.toLowerCase().includes('exam') ||
        item.title.toLowerCase().includes('salstenta');
      return isExam && new Date(item.startTime).getTime() > nowTime;
    })
    .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());

  const nextCourseExam =
    courseExams.find((item) => item.courseId === courseId) || courseExams[0];

  if (nextCourseExam) {
    const examDate = new Date(nextCourseExam.startTime);
    const { dateStr, timeStr, fullIso } = formatDateToIso(examDate);
    const timeDisplay = formatEventDisplayTime(nextCourseExam.startTime);

    options.push({
      id: 'next-exam',
      label: 'Before Exam Date',
      description: `${nextCourseExam.title} (${timeDisplay})`,
      targetDateTimeIso: fullIso,
      targetDate: dateStr,
      targetTime: timeStr,
      linkedEventId: nextCourseExam.id,
      linkedEventTitle: nextCourseExam.title,
      badgeType: 'exam',
      isRecommended: category === 'revision' || category === 'exam',
    });
  }

  // 6. End of This Week (Sunday 23:59:00)
  const sunday = new Date(now);
  const dayOfWeek = sunday.getDay(); // 0 is Sunday, 1 is Monday
  const daysUntilSunday = dayOfWeek === 0 ? 0 : 7 - dayOfWeek;
  sunday.setDate(sunday.getDate() + daysUntilSunday);
  sunday.setHours(23, 59, 0, 0);
  const sundayFormatted = formatDateToIso(sunday);

  options.push({
    id: 'end-of-week',
    label: 'End of This Week',
    description: `Sunday (${sunday.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}) at 23:59`,
    targetDateTimeIso: sundayFormatted.fullIso,
    targetDate: sundayFormatted.dateStr,
    targetTime: '23:59',
    badgeType: 'weekend',
    isRecommended: category === 'assignment',
  });

  return options;
}
