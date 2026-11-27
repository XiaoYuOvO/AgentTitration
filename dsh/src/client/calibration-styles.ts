export const calibrationStyles = `
.at-cal{--cal-line:var(--at-section-line);font-variant-numeric:tabular-nums;padding-bottom:2rem}
.at-cal .at-cal-mode,.at-cal-meta,.at-cal-axis summary span{font-size:.85em}
.at-cal .at-cal-jog,.at-cal .at-cal-axis{border:1px solid var(--cal-line);border-radius:.5rem;margin:.65rem 0}
.at-cal .at-cal-jog{padding:.7rem 1rem}.at-cal .at-cal-jog h2{margin:.2rem 0}
.at-cal .at-cal-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,8.5rem),1fr));gap:.8rem var(--at-column-gap);align-items:end}
.at-cal .at-cal-fields label{display:grid;gap:.28rem;max-width:none;align-content:end;font-size:.9em}
.at-cal .at-cal-fields input,.at-cal .at-cal-fields select{min-width:0;width:100%;box-sizing:border-box}
.at-cal .at-cal-fields button,.at-cal .at-cal-editor>button{justify-self:start}
.at-cal .at-cal-actions,.at-cal .at-cal-meta{display:flex;align-items:center;flex-wrap:wrap;gap:.5rem 1rem}
.at-cal .at-cal-axis summary{cursor:pointer;padding:.8rem 1rem;line-height:1.7}.at-cal-axis summary:focus-visible{outline:2px solid var(--at-accent)}
.at-cal-axis summary>strong{display:inline-block;min-width:5rem}.at-cal-axis summary span{display:inline-block;margin-inline-end:1.35rem}.at-cal-axis summary b{font-weight:550}
#calibration-disposition code{overflow-wrap:anywhere}#calibration-disposition dd{margin:.1rem 0 .6rem}#calibration-disposition fieldset{min-inline-size:0}
.at-cal .at-cal-body{border-top:1px solid var(--cal-line);padding:1rem}.at-cal-body p{margin:.65rem 0}
.at-cal .at-cal-editor{padding:.45rem 0 1rem;gap:.6rem}.at-cal .at-cal-editor legend,.at-cal-table caption{text-align:start;font-weight:600}
.at-cal .at-cal-pair{border-inline-start:2px solid var(--cal-line);padding:.2rem .7rem}.at-cal-pair .at-cal-meta,.at-cal-pair small{margin-top:.45rem}
.at-cal .at-cal-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr));gap:.7rem;padding:.8rem;background:color-mix(in srgb,var(--at-accent) 9%,transparent)}
.at-cal .at-cal-metrics div{display:grid;gap:.2rem}.at-cal .at-cal-table{overflow:auto}.at-cal .at-cal-table table{margin:.75rem 0}
.at-cal .at-cal-table caption{margin-bottom:.35rem}.at-cal .at-cal-review{padding:.75rem;margin-top:.65rem;border-inline-start:3px solid var(--at-accent)}
`;
