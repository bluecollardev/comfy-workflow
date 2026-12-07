import { t } from '../i18n'

/** What a waiting run asks for: `2x b200 or rtxpro6000`; the count only when it is more than one. */
export const cardsOf = (task) => {
  const list = task.gpus?.length ? task.gpus : task.gpu ? [task.gpu] : []
  return `${task.gpu_count > 1 ? `${task.gpu_count}x ` : ''}${list.length ? list.join(' or ') : t('podWait.poolDefault')}`
}
