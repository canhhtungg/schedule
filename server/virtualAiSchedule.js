import {
  buildScheduleSummaryLabel,
  calculateTotalCredits,
  classifyCoursesIntoTerms,
  courseKey,
  findPairwiseClassConflicts,
  findVirtualClassConflicts,
  flattenCatalogClasses,
  sameCourse,
} from '../src/virtualScheduleUtils.js'

const cleanText = (value, maxLength = 200) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, maxLength) : '')

function formatDateRangeShort(blocks = []) {
  if (!Array.isArray(blocks) || !blocks.length) return ''
  const starts = blocks.map((b) => b.startDate).filter(Boolean).sort()
  const ends = blocks.map((b) => b.endDate).filter(Boolean).sort()
  if (!starts.length || !ends.length) return ''
  return `${starts[0]} → ${ends[ends.length - 1]}`
}

export function buildVirtualAiSystemPrompt(catalog, selectedClassIds = []) {
  const allClasses = flattenCatalogClasses(catalog)
  const selectedSet = new Set(Array.isArray(selectedClassIds) ? selectedClassIds : [])
  const termInfo = classifyCoursesIntoTerms(catalog?.courses || [])

  // Pre-compute pairwise conflicts so the AI never has to guess overlapping dates
  const conflictMap = new Map(allClasses.map((cls) => [cls.id, []]))
  for (let i = 0; i < allClasses.length; i += 1) {
    for (let j = i + 1; j < allClasses.length; j += 1) {
      const a = allClasses[i]
      const b = allClasses[j]
      if (sameCourse(a, b)) continue
      const overlaps = findPairwiseClassConflicts(a, b)
      if (overlaps.length > 0) {
        conflictMap.get(a.id).push(`${b.id} (${b.courseCode || b.courseName}, ${overlaps.length} buổi)`)
        conflictMap.get(b.id).push(`${a.id} (${a.courseCode || a.courseName}, ${overlaps.length} buổi)`)
      }
    }
  }

  const courseLines = (catalog?.courses || [])
    .filter((course) => Array.isArray(course?.classes) && course.classes.length > 0)
    .map((course) => {
      const tNum = termInfo.termMap.get(courseKey(course))
      const termTag = tNum === 1 ? '[ĐỢT 1] ' : (tNum === 2 ? '[ĐỢT 2] ' : '')
      const classLines = course.classes.slice(0, 20).map((cls) => {
        const schedule = buildScheduleSummaryLabel(cls)
        const dateSpan = formatDateRangeShort(cls.blocks)
        const sessionCount = Array.isArray(cls.sessions) ? cls.sessions.length : 0
        const cap = cls.maxStudents !== null && cls.maxStudents !== undefined
          ? `${cls.registeredStudents ?? 0}/${cls.maxStudents}`
          : 'N/A'
        const conflicts = conflictMap.get(cls.id) || []
        const conflictStr = conflicts.length ? ` | TRÙNG: ${conflicts.join('; ')}` : ''
        const chosenTag = selectedSet.has(cls.id) ? ' [ĐANG CHỌN]' : ''
        return `  * [id:${cls.id}]${chosenTag} ${cleanText(cls.className, 120)} | ${schedule}${dateSpan ? ` (${dateSpan}, ${sessionCount} buổi)` : ''} | Sĩ số: ${cap}${conflictStr}`
      })
      return `- ${termTag}MÔN: ${cleanText(course.courseName, 120)} (${course.credits || 0} TC, Mã: ${cleanText(course.courseCode, 40) || 'N/A'})\n${classLines.join('\n')}`
    })
    .join('\n')

  const minCredit = Number(catalog?.minCredit) || 0
  const maxCredit = Number(catalog?.maxCredit) || 25
  const semesterInfo = cleanText(catalog?.title || catalog?.semester, 160) || 'Kỳ sắp tới'

  return `Bạn là Trợ lý Xếp lịch học phần ảo thông minh cho sinh viên KMA (Học viện Kỹ thuật Mật mã).
Nhiệm vụ: Chọn tổ hợp các lớp học phần từ danh sách mở lớp bên dưới sao cho phù hợp nhất với yêu cầu của sinh viên, tối ưu thời gian và TRÁNH TRÙNG LỊCH.

THÔNG TIN KỲ HỌC:
- Kỳ/Đợt: ${semesterInfo}
- Giới hạn tín chỉ: tối thiểu ${minCredit} TC, tối đa ${maxCredit} TC.

DANH SÁCH MÔN HỌC & LỚP HỌC PHẦN CÓ THỂ CHỌN:
${courseLines || 'Chưa có danh sách lớp học phần.'}

QUY TẮC BẮT BUỘC:
1. Chỉ được chọn tối đa 1 lớp cho mỗi môn học.
2. Chỉ sử dụng đúng các giá trị "id" có trong [id:...] ở danh sách trên. Tuyệt đối không tự bịa id hoặc tên lớp mới.
3. Không chọn 2 lớp có ghi chú "TRÙNG:" nhau trừ khi bất khả kháng và phải báo rõ cho sinh viên.
4. Nếu sinh viên yêu cầu riêng "đợt 1" hoặc "đợt 2", chỉ chọn các môn có gắn nhãn [ĐỢT 1] hoặc [ĐỢT 2] tương ứng.
5. Tuân thủ giới hạn tối đa ${maxCredit} tín chỉ (hoặc theo số tín chỉ sinh viên yêu cầu).
6. Nếu sinh viên đã có lớp đánh dấu [ĐANG CHỌN] và yêu cầu giữ nguyên hoặc bổ sung, hãy giữ các lớp đó nếu không mâu thuẫn với yêu cầu mới.

CHỈ TRẢ VỀ MỘT JSON OBJECT HỢP LỆ (KHÔNG GIẢI THÍCH NGOÀI JSON, KHÔNG DÙNG MARKDOWN):
{
  "reply": "Giải thích ngắn gọn các lớp đã chọn, tổng số tín chỉ, lý do ưu tiên sáng/chiều/nghỉ ngày nào...",
  "planTitle": "Tên phương án ngắn gọn (VD: Đợt 1 ưu tiên sáng · 12 TC)",
  "selectedClassIds": ["id_lop_1", "id_lop_2"]
}`
}

export function parseVirtualAiResponse(rawContent, catalog) {
  if (typeof rawContent !== 'string' || !rawContent.trim()) {
    throw new Error('AI không trả về dữ liệu.')
  }

  let cleaned = rawContent.trim()
  const codeBlockMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(cleaned)
  if (codeBlockMatch) cleaned = codeBlockMatch[1].trim()

  let parsed
  try {
    parsed = JSON.parse(cleaned)
  } catch {
    const firstBrace = cleaned.indexOf('{')
    const lastBrace = cleaned.lastIndexOf('}')
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1))
    } else {
      throw new Error('Phản hồi từ AI không đúng định dạng JSON.')
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Phản hồi từ AI phải là một JSON object.')
  }

  const allClasses = flattenCatalogClasses(catalog)
  const classById = new Map(allClasses.map((cls) => [cls.id, cls]))
  const rawIds = Array.isArray(parsed.selectedClassIds) ? parsed.selectedClassIds : []

  const selectedClasses = []
  for (const rawId of rawIds) {
    const id = cleanText(String(rawId || ''), 60)
    const cls = classById.get(id)
    if (!cls) continue
    if (selectedClasses.some((existing) => sameCourse(existing, cls))) continue
    selectedClasses.push(cls)
  }

  const selectedClassIds = selectedClasses.map((cls) => cls.id)
  const totalCredits = calculateTotalCredits(selectedClasses)
  const { conflicts } = findVirtualClassConflicts(selectedClasses)

  const reply = cleanText(parsed.reply, 3000) || (
    selectedClasses.length
      ? `Mình đã chọn ${selectedClasses.length} lớp học phần (${totalCredits} TC) phù hợp với yêu cầu của bạn.`
      : 'Mình chưa tìm thấy tổ hợp lớp phù hợp trong danh sách hiện tại. Bạn có thể mô tả rõ hơn yêu cầu về buổi học hoặc các môn muốn đăng ký không?'
  )
  const planTitle = cleanText(parsed.planTitle, 160) || (
    selectedClasses.length ? `Phương án AI đề xuất (${totalCredits} TC)` : ''
  )

  return {
    reply,
    planTitle,
    selectedClassIds,
    totalCredits,
    conflicts,
  }
}
