/**
 * Upload a skill with files (MindStone-Agent #403) on the Skills page: an Admin chooses the skill's
 * folder or a zip of it, reviews what was read (the id, label and description as plain text, every
 * file's path and size, anything left out), and makes a draft. The gateway checks every file and the
 * draft's file list (path, size, sha256) is shown before Install, on the draft itself.
 *
 * Everything is read in the browser, in memory (uploadedSkill.ts), and goes to the gateway as JSON. Names
 * and paths are shown as text; a file's contents are never shown. What this page checks first is for
 * feedback only: a refusal from the gateway is shown with the path and the reason it gave.
 */
import { useState } from 'react';
import { request } from 'librechat-data-provider';
import type { ChangeEvent } from 'react';
import type { SkillMeta, SkillUploadFile, UploadProblem, ReadResult } from './uploadedSkill';
import type { TranslationKeys } from '~/hooks';
import {
  filesRefusal,
  precheckSkillFiles,
  readFolderEntries,
  readZipEntries,
  skillFromEntries,
  uploadDraftBody,
} from './uploadedSkill';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

const BASE = '/api/mindstone/admin';

type Review = {
  source: string;
  meta: SkillMeta;
  instructions: string;
  files: SkillUploadFile[];
  leftOut: string[];
};

/** A refusal or a problem, in the page's words: the path, then why. */
export type ShownRefusal = { path?: string; reason: string };

export default function SkillUpload({
  busy,
  onDrafted,
}: {
  /** The page is doing something else: nothing is sent meanwhile. */
  busy: boolean;
  /** A draft was made (or replaced) from the upload. */
  onDrafted: (id: string) => Promise<void>;
}) {
  const localize = useLocalize();
  const [reading, setReading] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [readProblem, setReadProblem] = useState<UploadProblem | null>(null);
  const [sending, setSending] = useState(false);
  const [exists, setExists] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<ShownRefusal | null>(null);
  const [error, setError] = useState<string | null>(null);

  const problemText = (problem: UploadProblem) =>
    localize(`com_mindstone_skill_upload_problem_${problem.code}` as TranslationKeys, {
      0: visibleText(problem.path ?? ''),
    });

  const reset = () => {
    setReview(null);
    setReadProblem(null);
    setExists(null);
    setRefusal(null);
    setError(null);
  };

  const take = async (source: string, read: () => Promise<ReadResult>) => {
    reset();
    setReading(true);
    try {
      const result = await read();
      if (!result.ok) {
        setReadProblem(result.problem);
        return;
      }
      const skill = skillFromEntries(result.entries);
      if (!skill.ok) {
        setReadProblem(skill.problem);
        return;
      }
      setReview({
        source,
        meta: skill.meta,
        instructions: skill.instructions,
        files: skill.files,
        leftOut: result.leftOut,
      });
    } catch {
      setReadProblem({ code: 'zip_corrupt' });
    } finally {
      setReading(false);
    }
  };

  const onFolder = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    if (files.length === 0) return;
    const folder = (files[0].webkitRelativePath || files[0].name).split('/')[0];
    void take(folder, () => readFolderEntries(files));
  };

  const onZip = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    void take(file.name, () => readZipEntries(file));
  };

  const problems = review ? precheckSkillFiles(review.files) : [];
  const idMissing = review !== null && !review.meta.id.trim();
  const totalBytes = review?.files.reduce((sum, file) => sum + file.bytes.length, 0) ?? 0;

  const send = async (force: boolean) => {
    if (!review || sending) return;
    setSending(true);
    setRefusal(null);
    setError(null);
    try {
      const result = (await request.post(
        `${BASE}/skills/drafts`,
        uploadDraftBody(review.meta, review.instructions, review.files, force),
      )) as { skill: { id: string } };
      setReview(null);
      setExists(null);
      await onDrafted(result.skill.id);
    } catch (caught) {
      const response = (
        caught as { response?: { status?: number; data?: { error?: unknown; code?: unknown } } }
      )?.response;
      const text = typeof response?.data?.error === 'string' ? response.data.error : undefined;
      const refused = filesRefusal(caught);
      if (refused) {
        setRefusal(refused);
      } else if (response?.data?.code === 'request_too_large') {
        setRefusal({ reason: text ?? localize('com_mindstone_skill_upload_too_large') });
      } else if (response?.status === 409) {
        setExists(text ?? localize('com_mindstone_skill_upload_exists'));
      } else {
        setError(text ?? localize('com_mindstone_not_changed'));
      }
    } finally {
      setSending(false);
    }
  };

  const edit = (patch: Partial<SkillMeta>) => {
    if (!review) return;
    setReview({ ...review, meta: { ...review.meta, ...patch } });
    setExists(null);
  };

  const primary = 'rounded bg-surface-submit px-4 py-2 text-white disabled:opacity-50';
  const secondary =
    'rounded border border-accent-primary text-accent-primary hover:bg-surface-hover px-3 py-1 disabled:opacity-50';
  const input = 'rounded border border-border-medium bg-surface-secondary p-2';
  const picker =
    'cursor-pointer rounded border border-accent-primary px-3 py-1 text-accent-primary hover:bg-surface-hover';
  const disabled = busy || sending || reading;

  return (
    <div className="flex flex-col gap-3" data-testid="ms-skill-upload">
      <p className="text-sm text-text-secondary">{localize('com_mindstone_skill_upload_intro')}</p>
      <p className="text-sm text-text-secondary" data-testid="ms-skill-upload-link-note">
        {localize('com_mindstone_skill_upload_link_note')}
      </p>
      <div className="flex flex-wrap gap-2">
        <label className={picker}>
          {localize('com_mindstone_skill_upload_folder')}
          <input
            type="file"
            className="sr-only"
            data-testid="ms-skill-upload-folder"
            disabled={disabled}
            onChange={onFolder}
            {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
          />
        </label>
        <label className={picker}>
          {localize('com_mindstone_skill_upload_zip')}
          <input
            type="file"
            accept=".zip,application/zip"
            className="sr-only"
            data-testid="ms-skill-upload-zip"
            disabled={disabled}
            onChange={onZip}
          />
        </label>
      </div>
      {reading && (
        <p role="status" className="text-sm">
          {localize('com_mindstone_skill_upload_reading')}
        </p>
      )}
      {readProblem && (
        <p role="alert" className="text-status-error" data-testid="ms-skill-upload-read-problem">
          {problemText(readProblem)}
        </p>
      )}
      {review && (
        <div
          className="flex flex-col gap-3 rounded bg-surface-secondary p-3"
          data-testid="ms-skill-upload-review"
        >
          <h3 className="font-medium">
            {localize('com_mindstone_skill_upload_review', { 0: visibleText(review.source) })}
          </h3>
          <label className="flex flex-col gap-1 text-sm">
            {localize('com_mindstone_skill_field_id')}
            <input
              className={`${input} font-mono`}
              value={review.meta.id}
              disabled={disabled}
              onChange={(event) => edit({ id: event.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {localize('com_mindstone_skill_field_label')}
            <input
              className={input}
              value={review.meta.label}
              disabled={disabled}
              onChange={(event) => edit({ label: event.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {localize('com_mindstone_skill_field_description')}
            <input
              className={input}
              value={review.meta.description}
              disabled={disabled}
              onChange={(event) => edit({ description: event.target.value })}
            />
          </label>
          <div className="text-sm">
            <p className="font-medium">
              {localize('com_mindstone_skill_upload_files', {
                0: String(review.files.length),
                1: String(totalBytes),
              })}
            </p>
            {review.files.length === 0 ? (
              <p className="text-text-secondary">
                {localize('com_mindstone_skill_upload_no_files')}
              </p>
            ) : (
              <ul className="ml-5 list-disc" data-testid="ms-skill-upload-files">
                {review.files.map((file) => (
                  <li key={file.path} className="break-all">
                    <span className="font-mono">{visibleText(file.path)}</span>{' '}
                    <span className="text-text-secondary">
                      {localize('com_mindstone_skill_upload_bytes', {
                        0: String(file.bytes.length),
                      })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {review.leftOut.length > 0 && (
            <div className="text-sm" data-testid="ms-skill-upload-left-out">
              <p className="font-medium">
                {localize('com_mindstone_skill_upload_left_out', {
                  0: String(review.leftOut.length),
                })}
              </p>
              <ul className="ml-5 list-disc">
                {review.leftOut.map((path) => (
                  <li key={path} className="break-all font-mono">
                    {visibleText(path)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {(problems.length > 0 || idMissing) && (
            <div
              role="alert"
              className="text-sm text-status-error"
              data-testid="ms-skill-upload-problems"
            >
              <p>{localize('com_mindstone_skill_upload_problems')}</p>
              <ul className="ml-5 list-disc">
                {idMissing && <li>{localize('com_mindstone_skill_upload_id_needed')}</li>}
                {problems.map((problem, index) => (
                  <li key={index} className="break-all">
                    {problemText(problem)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {refusal && (
            <div
              role="alert"
              className="text-sm text-status-error"
              data-testid="ms-skill-upload-refusal"
            >
              <p>
                {refusal.path !== undefined
                  ? localize('com_mindstone_skill_upload_refused_path', {
                      0: visibleText(refusal.path),
                    })
                  : localize('com_mindstone_skill_upload_refused')}
              </p>
              <p>
                {localize('com_mindstone_skill_upload_refused_reason', {
                  0: visibleText(refusal.reason),
                })}
              </p>
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-status-error">
              {visibleText(error)}
            </p>
          )}
          {exists && (
            <p role="status" className="text-sm">
              {visibleText(exists)}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {exists ? (
              <button
                type="button"
                className={primary}
                disabled={disabled || problems.length > 0 || idMissing}
                onClick={() => void send(true)}
              >
                {localize('com_mindstone_skill_upload_replace')}
              </button>
            ) : (
              <button
                type="button"
                className={primary}
                disabled={disabled || problems.length > 0 || idMissing}
                onClick={() => void send(false)}
              >
                {localize('com_mindstone_skill_upload_create')}
              </button>
            )}
            <button type="button" className={secondary} disabled={sending} onClick={reset}>
              {localize('com_mindstone_skill_cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
