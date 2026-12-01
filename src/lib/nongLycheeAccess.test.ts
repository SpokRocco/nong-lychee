import { describe, expect, it } from 'vitest';
import {
  analyzeChatKnowledgeGaps,
  exportAccessFilePack,
  importAccessFilePack,
  ingestSchoolFile,
  promoteChatOrManualKnowledge,
  recordLocalChat,
  scoreThaiRelevance,
  searchOfflineKnowledge,
  deleteKnowledgeDocument,
} from './nongLycheeAccess';

describe('nongLycheeAccess offline store & search', () => {
  it('scores relevant Thai text significantly higher than unrelated text', () => {
    const rel = scoreThaiRelevance(
      'รับสมัครนักเรียน ป.1 วันไหน',
      'ประกาศรับสมัครนักเรียนใหม่ชั้น ป.1 ระหว่างวันที่ 15-20 มีนาคม นำสูติบัตรมาด้วย',
      'admission.pdf',
      'รับสมัครเรียน',
    );
    const irr = scoreThaiRelevance(
      'รับสมัครนักเรียน ป.1 วันไหน',
      'รายการอาหารกลางวันวันจันทร์ ข้าวผัดไข่และต้มจืดตำลึง',
      'lunch.txt',
      'โภชนาการ',
    );
    expect(rel).toBeGreaterThan(0.45);
    expect(rel).toBeGreaterThan(irr * 2);
  });

  it('uploads file offline, searches it, exports and re-imports Access Pack', async () => {
    const file = new File(
      ['ตารางกิจกรรมวันกีฬาสีโรงเรียนบ้านหาดเค็ด จัดวันที่ 25 ธันวาคม ณ สนามโรงเรียน มีแข่งวิ่งและชักเย่อ'],
      'sports-day.txt',
      { type: 'text/plain' },
    );
    const { document, savedTo } = await ingestSchoolFile(file, { category: 'กิจกรรม/ปฏิทิน' });
    expect(savedTo).toBe('offline');

    const hits = await searchOfflineKnowledge('วันกีฬาสีจัดวันไหน');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].file_name).toBe('sports-day.txt');

    const pack = await exportAccessFilePack();
    expect(pack.format).toBe('nong-lychee-access-pack/v1');
    expect(pack.schema).toBe('nong_lychee');
    expect(pack.documents.some((d) => d.id === document.id)).toBe(true);

    await deleteKnowledgeDocument(document);
    const hitsAfterDelete = await searchOfflineKnowledge('วันกีฬาสีจัดวันไหน');
    expect(hitsAfterDelete.find((h) => h.file_name === 'sports-day.txt')).toBeUndefined();

    const imported = await importAccessFilePack(JSON.stringify(pack));
    expect(imported.documents).toBeGreaterThanOrEqual(1);
    const hitsAfterImport = await searchOfflineKnowledge('วันกีฬาสีจัดวันไหน');
    expect(hitsAfterImport.some((h) => h.file_name === 'sports-day.txt')).toBe(true);
  });

  it('records local chat and promotes conversation into knowledge', async () => {
    const row = await recordLocalChat({
      channel: 'WEB',
      mode: 'SCHOOL_INFO',
      user_role: 'ผู้ปกครอง',
      question: 'เวลาเข้าแถวเคารพธงชาติกี่โมง',
      topic_tag: 'ไม่มีข้อมูล',
      ai_response: 'ยังไม่ทราบข้อมูล',
      emotion_used: 'SAD',
    });
    const gapText = await analyzeChatKnowledgeGaps(7);
    expect(gapText).toContain('เวลาเข้าแถวเคารพธงชาติกี่โมง');

    const trained = await promoteChatOrManualKnowledge({
      chatId: row.id,
      question: row.question,
      answer: 'นักเรียนเข้าแถวเคารพธงชาติเวลา 08.00 น. ทุกเช้าวันจันทร์ถึงศุกร์ค่ะ',
      category: 'ตารางเรียน/วิชาการ',
    });
    expect(trained.document.source_type).toBe('TRAINED_CHAT');

    const hits = await searchOfflineKnowledge('เข้าแถวธงชาติกี่โมง');
    expect(hits.some((h) => h.content.includes('08.00 น.'))).toBe(true);
  });
});
