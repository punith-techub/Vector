import { ArrowRight, Boxes, Braces, Code2, Cpu, ListOrdered, Search, Workflow } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Preset } from '../../api/contracts'

const labs = {
  'binary-search-lab': { title: 'Binary Search', category: 'Algorithms', Icon: Search, description: 'Find a value in a sorted array.', concept: 'Binary search repeatedly halves the part of a sorted list it needs to check.', question: 'Why does binary search check the middle value?' },
  'stack-queue-sim': { title: 'Stack & Queue', category: 'Data Structures', Icon: Boxes, description: 'Discover what comes out first.', concept: 'A stack removes the last item added. A queue removes the first item added.', question: 'What is the difference between a stack and a queue?' },
  'c-dynamic-memory': { title: 'Memory Management', category: 'Computer Fundamentals', Icon: Cpu, description: 'Watch a C program allocate, resize and free memory.', concept: 'Programs request storage when they need space and release it when they are done. This lab models a virtual C heap.', question: 'Why does a C program need to free memory?' },
  'sorting-bottleneck': { title: 'Sorting Algorithms', category: 'Algorithms', Icon: ListOrdered, description: 'See how different algorithms put values in order.', concept: 'Sorting algorithms arrange values in order. Compare the recorded steps to see how each algorithm works.', question: 'How do the sorting algorithms in this lab differ?' },
  'order-transaction-app': { title: 'Real-world Application', category: 'Software Engineering', Icon: Workflow, description: 'Follow an order through a multi-file program.', concept: 'A program can split a task across files. Select a function to see what it calls and where its source lives.', question: 'How does this application process an order?' },
  'enterprise-multilang': { title: 'Explore More Languages', category: 'Advanced Learning', Icon: Braces, description: 'Read and connect Java, COBOL and Fortran code.', concept: 'Explore how different languages express program structure. This lab analyzes source code without running it.', question: 'How do the files in this lab connect?' },
}

export function lessonFor(preset: Preset) {
  return labs[preset.id as keyof typeof labs] ?? {
    title: preset.title, category: preset.category, Icon: Code2, description: preset.description,
    concept: preset.description, question: 'How is this code organized?',
  }
}

export function LearningHome({ presets, loading, error, open, resume, retry, source, busy }: {
  presets: Preset[]; loading: boolean; error?: string | null; open: (id: string) => void
  resume?: () => void; retry: () => void; source: ReactNode; busy: boolean
}) {
  return <main id="learning-home" className="learning-home" tabIndex={-1}>
    <section className="learning-hero">
      <div>
        <p className="learning-kicker">VECTOR LEARNING PLAYGROUND</p>
        <h1>Understand code,<br />one step at a time.</h1>
        <p>Follow a program’s logic, try your own inputs, and see what changes as it runs.</p>
        <div className="hero-actions"><a className="button run-button" href="#learning-labs">Browse Learning Labs <ArrowRight size={16} /></a>
          {resume && <button className="button" onClick={resume}>Resume playground</button>}</div>
      </div>
      <div className="hero-diagram" aria-hidden="true">
        <span><Code2 size={21} /> Read the code</span><i /><span><ListOrdered size={21} /> Watch the steps</span><i /><span><Cpu size={21} /> Look inside memory</span>
      </div>
    </section>
    <section id="learning-labs" data-tour-target="labs" aria-labelledby="learning-labs-title">
      <h2 id="learning-labs-title">Learning Labs</h2>
      <p className="section-caption">Choose a topic and start with a working example.</p>
      {loading && <p role="status">Loading Learning Labs…</p>}
      {!loading && (error || !presets.length) && <div className="learning-message"><p role={error ? 'alert' : 'status'}>{error ?? 'No Learning Labs are available from the service.'}</p><button className="button" onClick={retry}>Retry connection</button></div>}
      <div className="lesson-grid">{presets.map((preset) => {
        const { Icon, title, category, description } = lessonFor(preset)
        return <article key={preset.id} className="lesson-card">
          <div className="lesson-icon"><Icon size={23} aria-hidden="true" /></div>
          <small>{category}</small><h3>{title}</h3><p>{description}</p>
          <button className="lesson-link" aria-label={'Start learning ' + title} disabled={busy} onClick={() => open(preset.id)}>Start learning <ArrowRight size={15} /></button>
        </article>
      })}</div>
    </section>
    <section className="custom-source"><div><h2>Explore Your Own Code</h2><p className="section-caption">Paste your code to see how it fits together.</p></div>{source}</section>
  </main>
}
