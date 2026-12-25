// Keep the form inputs as the single source of truth, including the existing
// limits, business-day recalculation and non-Android browser picker.
Object.assign(shapes,{
  calendar:'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4M8 14h2m4 0h2m-8 3h2',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2'
})
let datePickerOpen=false
function mountDateFields(root){
  if(!window.GoldNative?.pickDate)return
  for(const input of root.querySelectorAll('input[type=date],input[type=datetime-local]')){
    const original=input.closest('label')
    const overview=original.classList.contains('asof')
    const timed=input.type==='datetime-local'
    const title=overview?'截至':original.textContent.trim()
    const row=document.createElement('div')
    row.className=overview?'date-overview':'date-fields full'
    const day=document.createElement('button')
    day.type='button'
    day.className='date-choice'
    day.setAttribute('aria-haspopup','dialog')
    const time=timed?day.cloneNode():null
    row.append(day)
    if(time)row.append(time)
    original.hidden=true
    original.after(row)

    function display(){
      const [datePart,timePart]=input.value.split('T')
      const formatted=datePart.replaceAll('-','.')
      const shown=datePart===today()&&!timed?(overview?'今天':'今天 · '+formatted):formatted
      day.innerHTML=icon('calendar')+'<span>'+(timed?title.replace('时间','日期'):title)+'</span><strong>'+esc(shown)+'</strong>'
      if(time)time.innerHTML=icon('clock')+'<span>'+esc(title)+'</span><strong>'+esc(timePart)+'</strong>'
    }
    async function pick(kind){
      if(datePickerOpen)return
      datePickerOpen=true
      closePad()
      const previous=input.value
      const [datePart,timePart]=previous.split('T')
      try{
        const result=await GoldNative.pickDate({
          kind,value:kind==='time'?timePart:datePart,min:input.min.slice(0,10),max:input.max.slice(0,10),today:today()
        })
        if(result.cancelled||!input.isConnected||input.value!==previous||root===dlg&&!dlg.open)return
        const next=kind==='time'?datePart+'T'+result.value:result.value+(timed?'T'+timePart:'')
        if(next===previous)return
        input.value=next
        if(!input.value||!input.validity.valid){input.value=previous;return}
        display()
        input.dispatchEvent(new Event('input',{bubbles:true}))
        input.dispatchEvent(new Event('change',{bubbles:true}))
      }catch{
        // The device couldn't show its dialog. Leave a usable browser control.
        if(input.isConnected){
          row.remove()
          original.hidden=false
          input.focus()
        }
      }finally{datePickerOpen=false}
    }
    day.onclick=()=>pick('date')
    if(time)time.onclick=()=>pick('time')
    display()
  }
}
